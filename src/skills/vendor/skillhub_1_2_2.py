#!/usr/bin/env python3
"""Data Agent SkillHub CLI：安装官方数据技能、调用技能查询。仅依赖 Python 标准库（3.7+）。

配置优先级：环境变量 DATA_AGENT_BASE_URL / DATA_AGENT_API_KEY > ~/.data-agent/config.json。
"""

import argparse
import io
import json
import os
import platform
import shutil
import sys
import urllib.error
import urllib.parse
import urllib.request
import zipfile
from pathlib import Path

VERSION = "1.2.2"
VERSION_FILE = ".skillhub-version"
NETWORK_HINT = "网络不通，请先连接公司内网再进行分析"
CONFIG_DIR = Path.home() / ".data-agent"
CONFIG_FILE = CONFIG_DIR / "config.json"
SKILL_ROOTS = (
    Path.home() / ".cursor" / "skills",
    Path.home() / ".claude" / "skills",
    Path.home() / ".codex" / "skills",
    Path.home() / ".agents" / "skills",
)
DEFAULT_SKILL_ROOT = Path.home() / ".agents" / "skills"
TIMEOUT_SECONDS = 120


class CliError(Exception):
    exit_code = 1


class NeedUserInput(CliError):
    """缺少必填参数：AI 应把追问转达给用户，拿到答案后再调用。"""
    exit_code = 2

    def __init__(self, missing, asks):
        self.missing = missing
        self.asks = asks
        lines = ["缺少必填参数：" + "、".join(missing), "请先向用户追问，不要自行假设取值："]
        lines += [f"  - {ask}" for ask in asks]
        super().__init__("\n".join(lines))


class SkillUpdated(CliError):
    """本机技能已更新：本次不查数，AI 应先阅读新的 SKILL.md 再重新调用。"""
    exit_code = 3


def _utf8_stdio():
    for stream in (sys.stdout, sys.stderr):
        if hasattr(stream, "reconfigure"):
            stream.reconfigure(encoding="utf-8", errors="replace")


def load_config():
    data = {}
    if CONFIG_FILE.is_file():
        try:
            data = json.loads(CONFIG_FILE.read_text(encoding="utf-8")) or {}
        except (OSError, ValueError):
            data = {}
    base_url = os.environ.get("DATA_AGENT_BASE_URL") or data.get("base_url") or ""
    api_key = os.environ.get("DATA_AGENT_API_KEY") or data.get("api_key") or ""
    return {"base_url": base_url.strip().rstrip("/"), "api_key": api_key.strip()}


def save_config(base_url=None, api_key=None):
    current = {}
    if CONFIG_FILE.is_file():
        try:
            current = json.loads(CONFIG_FILE.read_text(encoding="utf-8")) or {}
        except (OSError, ValueError):
            current = {}
    if base_url:
        current["base_url"] = base_url.strip().rstrip("/")
    if api_key:
        current["api_key"] = api_key.strip()
    CONFIG_DIR.mkdir(parents=True, exist_ok=True)
    CONFIG_FILE.write_text(json.dumps(current, ensure_ascii=False, indent=2), encoding="utf-8")
    if os.name != "nt":
        os.chmod(str(CONFIG_FILE), 0o600)
    return current


def mask(value):
    return value[:19] + "..." if len(value) > 19 else ("(未设置)" if not value else value)


def client_info():
    return f"skillhub-cli/{VERSION} python/{platform.python_version()} {platform.system()} {platform.release()}"


def request(path, *, method="GET", payload=None, config=None):
    cfg = config or load_config()
    if not cfg["base_url"]:
        raise CliError("缺少 DATA_AGENT_BASE_URL：请按 SkillHub 页面「CLI 用户」步骤重新安装，或执行 skillhub config --base-url <地址>")
    if not cfg["api_key"]:
        raise CliError("缺少 DATA_AGENT_API_KEY：请到 SkillHub 页面生成个人 Key，然后执行 skillhub config --api-key <Key>")
    data = None if payload is None else json.dumps(payload, ensure_ascii=False).encode("utf-8")
    req = urllib.request.Request(cfg["base_url"] + path, data=data, method=method, headers={
        "Authorization": "Bearer " + cfg["api_key"],
        "Content-Type": "application/json",
        "Accept": "application/json",
        "X-SkillHub-Client": client_info(),
    })
    try:
        with urllib.request.urlopen(req, timeout=TIMEOUT_SECONDS) as resp:
            headers = {
                "content-type": resp.headers.get("Content-Type") or "",
                "x-skillhub-version": resp.headers.get("X-SkillHub-Version") or "",
            }
            return headers, resp.read()
    except urllib.error.HTTPError as exc:
        body = exc.read()
        try:
            payload = json.loads(body.decode("utf-8"))
            message = payload.get("message")
            missing = (payload.get("data") or {}).get("missing_params")
        except (ValueError, UnicodeDecodeError, AttributeError):
            message, missing = "", None
        if missing:
            raise NeedUserInput(missing, payload["data"].get("ask_user") or []) from None
        if exc.code in (502, 503, 504):
            raise CliError(NETWORK_HINT) from None
        raise CliError(f"HTTP {exc.code}: {message or exc.reason}") from None
    except (urllib.error.URLError, TimeoutError):
        raise CliError(NETWORK_HINT) from None


def request_json(path, **kwargs):
    _, body = _response_parts(request(path, **kwargs))
    try:
        payload = json.loads(body.decode("utf-8"))
    except (ValueError, UnicodeDecodeError):
        raise CliError("服务端返回的不是 JSON") from None
    if payload.get("code") != 0:
        raise CliError(payload.get("message") or "请求失败")
    return payload.get("data")


def _response_parts(result):
    """request() 返回 (headers, body)。兼容旧调用方返回的 (content_type, body)。"""
    headers, content = result
    if isinstance(headers, str):
        return {"content-type": headers, "x-skillhub-version": ""}, content
    return headers, content


def _version_key(value):
    parts = []
    for piece in str(value or "").split("."):
        if not piece.isdigit():
            break
        parts.append(int(piece))
    return tuple(parts)


def skill_roots(explicit_dir=None):
    if explicit_dir:
        return [Path(explicit_dir).expanduser()]
    roots = [root for root in SKILL_ROOTS if root.parent.is_dir()]
    return roots or [DEFAULT_SKILL_ROOT]


def extract_skill(content, skill_id, root):
    """Extract the package under root/skill_id, rejecting entries outside that directory."""
    root = root.resolve()
    target = (root / skill_id).resolve()
    if target.parent != root:
        raise CliError("非法的技能 ID")
    with zipfile.ZipFile(io.BytesIO(content)) as archive:
        members = archive.infolist()
        for member in members:
            dest = (root / member.filename).resolve()
            if dest != target and target not in dest.parents:
                raise CliError(f"技能包包含非法路径: {member.filename}")
        if target.exists():
            shutil.rmtree(str(target))
        root.mkdir(parents=True, exist_ok=True)
        for member in members:
            dest = (root / member.filename).resolve()
            if member.is_dir():
                dest.mkdir(parents=True, exist_ok=True)
                continue
            dest.parent.mkdir(parents=True, exist_ok=True)
            dest.write_bytes(archive.read(member))
    return target


def write_installed_version(target, version):
    (target / VERSION_FILE).write_text(str(version).strip() + "\n", encoding="utf-8")


def install_package(content, skill_id, version, explicit_dir=None):
    installed = []
    for root in skill_roots(explicit_dir):
        target = extract_skill(content, skill_id, root)
        write_installed_version(target, version)
        installed.append(target)
    return installed


def catalog_skill(catalog, skill_id):
    for section in catalog.get("sections") or []:
        for skill in section.get("skills") or []:
            if skill.get("id") == skill_id:
                return skill
    raise CliError("技能不存在")


def local_skill_versions(skill_id, explicit_dir=None):
    versions = []
    for root in skill_roots(explicit_dir):
        skill_dir = root / skill_id
        if not (skill_dir / "SKILL.md").is_file():
            versions.append("")
            continue
        version_file = skill_dir / VERSION_FILE
        versions.append(version_file.read_text(encoding="utf-8").strip() if version_file.is_file() else "")
    return versions


def maybe_update_cli(catalog):
    """服务端 CLI 更新时，替换 ~/.data-agent/bin/skillhub.py 后用新脚本继续当前命令。"""
    remote = str(catalog.get("cli_version") or "")
    if not remote or _version_key(remote) <= _version_key(VERSION):
        return
    if os.environ.get("SKILLHUB_CLI_UPDATED") == "1":
        return
    _, content = _response_parts(request("/skillhub/skillhub.py"))
    if b"def main" not in content:
        raise CliError("服务端没有返回可用的 skillhub.py")
    target = CONFIG_DIR / "bin" / "skillhub.py"
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_bytes(content)
    os.environ["SKILLHUB_CLI_UPDATED"] = "1"
    os.execv(sys.executable, [sys.executable, str(target)] + sys.argv[1:])


def fetch_catalog():
    catalog = request_json("/api/skillhub/catalog")
    maybe_update_cli(catalog)
    return catalog


def ensure_skill_current(skill_id, explicit_dir=None):
    """比对服务端技能版本。返回 (是否刚更新, 安装目录列表, 服务端版本)。"""
    skill_id = skill_id.strip()
    catalog = fetch_catalog()
    remote = str(catalog_skill(catalog, skill_id).get("version") or "")
    if not remote:
        raise CliError("服务端没有返回技能版本")
    local = local_skill_versions(skill_id, explicit_dir)
    if local and all(text == remote for text in local):
        return False, [root / skill_id for root in skill_roots(explicit_dir)], remote
    headers, content = _response_parts(request("/api/skillhub/skills/" + urllib.parse.quote(skill_id) + "/package"))
    if "zip" not in (headers.get("content-type") or ""):
        raise CliError("服务端没有返回技能包")
    paths = install_package(content, skill_id, remote, explicit_dir)
    return True, paths, remote


def cmd_install(args):
    skill_id = args.skill.strip()
    headers, content = _response_parts(request("/api/skillhub/skills/" + urllib.parse.quote(skill_id) + "/package"))
    if "zip" not in (headers.get("content-type") or ""):
        raise CliError("服务端没有返回技能包")
    version = headers.get("x-skillhub-version") or ""
    for target in install_package(content, skill_id, version, args.dir):
        print(f"已安装 {skill_id} -> {target}")
    print("重新打开 AI 工具（或新建会话）后即可使用该技能。")


def cmd_sync(args):
    skill_id = args.skill.strip()
    updated, paths, remote = ensure_skill_current(skill_id, args.dir)
    if not updated:
        print(f"已是最新 {remote}")
        return
    for path in paths:
        print(f"已更新 {skill_id} -> {remote}，请重新阅读 {path / 'SKILL.md'} 后再回答")


def cmd_list(args):
    data = fetch_catalog()
    print(f"Key 所属用户：{data.get('owner') or '-'}")
    for section in data.get("sections") or []:
        print(f"\n[{section.get('title')}]")
        for skill in section.get("skills") or []:
            installed = [str(root) for root in SKILL_ROOTS if (root / skill["id"] / "SKILL.md").is_file()]
            state = "已安装" if installed else "未安装"
            line = f"[{skill.get('biz_line_name')}] " if skill.get("biz_line_name") else ""
            print(f"  {line}{skill['id']}  {skill.get('name')}  ({state})")
            print(f"    {skill.get('summary') or ''}")


def read_text_auto(path):
    """按文件头解码。PowerShell 5 的 > / Out-File 默认是 UTF-16 LE（FF FE），utf-8-sig 认不出。"""
    raw = Path(path).read_bytes()
    if raw.startswith(b"\xff\xfe") or raw.startswith(b"\xfe\xff"):
        return raw.decode("utf-16")
    if raw.startswith(b"\xef\xbb\xbf"):
        return raw.decode("utf-8-sig")
    return raw.decode("utf-8")


def read_params(args):
    if args.params_file:
        text = read_text_auto(args.params_file)
    elif args.params == "-":
        text = sys.stdin.read()
    else:
        text = args.params or "{}"
    try:
        params = json.loads(text.strip() or "{}")
    except ValueError as exc:
        raise CliError(f"--params 不是合法 JSON：{exc}；PowerShell 下请用管道传入并写 --params -，或用 --params-file") from None
    if not isinstance(params, dict):
        raise CliError("--params 必须是 JSON 对象")
    return params


def cmd_run(args):
    params = read_params(args)
    updated, paths, remote = ensure_skill_current(args.skill)
    if updated:
        lines = [f"技能 {args.skill.strip()} 已更新到 {remote}。请先阅读新的 SKILL.md，再按新说明重新调用。本次未执行查询。"]
        lines += [f"  {path / 'SKILL.md'}" for path in paths]
        raise SkillUpdated("\n".join(lines))
    payload = {"skill": args.skill, "tool": args.tool, "params": params, "question": args.question}
    data = request_json("/api/skillhub/run", method="POST", payload=payload)
    text = json.dumps(data, ensure_ascii=False, indent=None if args.compact else 2, default=str)
    if args.output:
        target = Path(args.output)
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes((text + "\n").encode("utf-8"))
        print(str(target))
        return
    print(text)


def cmd_config(args):
    if args.base_url or args.api_key:
        save_config(args.base_url, args.api_key)
    cfg = load_config()
    print(f"配置文件：{CONFIG_FILE}")
    print(f"DATA_AGENT_BASE_URL = {cfg['base_url'] or '(未设置)'}")
    print(f"DATA_AGENT_API_KEY  = {mask(cfg['api_key'])}")


def build_parser():
    parser = argparse.ArgumentParser(prog="skillhub", description="Data Agent SkillHub CLI")
    parser.add_argument("--version", action="version", version=VERSION)
    sub = parser.add_subparsers(dest="command")

    install = sub.add_parser("install", help="安装技能到本机 AI 工具的 skills 目录")
    install.add_argument("skill")
    install.add_argument("--dir", help="指定安装目录（默认安装到已存在的 ~/.cursor、~/.claude、~/.codex、~/.agents 下的 skills）")
    install.set_defaults(func=cmd_install)

    listing = sub.add_parser("list", help="列出可用技能并检查 Key")
    listing.set_defaults(func=cmd_list)

    sync = sub.add_parser("sync", help="比对服务端技能版本，有新版本时先更新本机技能")
    sync.add_argument("skill")
    sync.add_argument("--dir", help="指定安装目录（默认与 install 相同）")
    sync.set_defaults(func=cmd_sync)

    run = sub.add_parser("run", help="调用技能工具")
    run.add_argument("skill")
    run.add_argument("tool")
    run.add_argument("--question", required=True, help="用户的原始问题，写入查询审计")
    run.add_argument("--params", default="{}", help="JSON 对象；传 - 表示从标准输入读取")
    run.add_argument("--params-file", help="从 JSON 文件读取参数。UTF-8、带 BOM 的 UTF-8、PowerShell 写出的 UTF-16 都可以")
    run.add_argument("--output", help="把结果 JSON 写成 UTF-8 文件。不要再用 PowerShell 的 > 重定向，否则会存成 UTF-16")
    run.add_argument("--compact", action="store_true", help="单行输出 JSON")
    run.set_defaults(func=cmd_run)

    config = sub.add_parser("config", help="查看或保存连接配置")
    config.add_argument("--base-url")
    config.add_argument("--api-key")
    config.set_defaults(func=cmd_config)
    return parser


def main(argv=None):
    _utf8_stdio()
    parser = build_parser()
    args = parser.parse_args(argv)
    if not getattr(args, "func", None):
        parser.print_help()
        return 1
    try:
        args.func(args)
    except NeedUserInput as exc:
        print(f"需要用户补充信息：{exc}", file=sys.stderr)
        return exc.exit_code
    except SkillUpdated as exc:
        print(str(exc), file=sys.stderr)
        return exc.exit_code
    except CliError as exc:
        print(f"错误：{exc}", file=sys.stderr)
        return exc.exit_code
    return 0


if __name__ == "__main__":
    sys.exit(main())
