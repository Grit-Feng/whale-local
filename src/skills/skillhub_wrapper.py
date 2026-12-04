"""Project-local boundary around the audited SkillHub CLI. No shell/global install."""
import contextlib
import ctypes
import hashlib
import importlib.util
import io
import json
import os
from pathlib import Path, PurePosixPath
import re
import shutil
import stat
import sys
import tempfile
import urllib.error
import urllib.request
import uuid
import zipfile

BASE = 'https://data-agent.lzzg365.com'
MAX_BYTES = 4 * 1024 * 1024
ACTIVE_KEY = ''
VENDOR_FILE = 'skillhub_1_2_2.py'
VENDOR_HASH = 'd4bc2f017b36d81b4d0b5e82d8fb1e4606c2d76fe5270dc72f27fa7ab7ed1774'


class AdapterError(Exception):
    """Only controlled text/metadata crosses this boundary, never CLI stderr."""
    def __init__(self, code, message, *, status='failed', http_status=None):
        super().__init__(message)
        self.response = {'ok': False, 'status': status, 'error': {
            'code': code, 'message': message, 'retryable': False}}
        if http_status is not None:
            self.response['error']['httpStatus'] = http_status


def needs_input():
    return AdapterError('needs_input', '缺少必填查询参数，请补充日期范围或所需筛选条件后重试。', status='needs_input')


def dpapi(data, decrypt=False):
    if os.name != 'nt':
        raise ValueError('当前凭据存储仅支持 Windows DPAPI')
    from ctypes import wintypes
    class Blob(ctypes.Structure):
        _fields_ = [('cbData', wintypes.DWORD), ('pbData', ctypes.POINTER(ctypes.c_byte))]
    buf = ctypes.create_string_buffer(data)
    source = Blob(len(data), ctypes.cast(buf, ctypes.POINTER(ctypes.c_byte)))
    result = Blob()
    fn = ctypes.windll.crypt32.CryptUnprotectData if decrypt else ctypes.windll.crypt32.CryptProtectData
    if not fn(ctypes.byref(source), None, None, None, None, 1, ctypes.byref(result)):
        raise ValueError('无法读取或保存本机凭据，请重新配置')
    try:
        return ctypes.string_at(result.pbData, result.cbData)
    finally:
        ctypes.windll.kernel32.LocalFree(result.pbData)


def safe_extract(content, skill_id, root):
    root = Path(root).resolve()
    if not re.fullmatch(r'[a-z0-9][a-z0-9-]{0,79}', skill_id):
        raise ValueError('非法技能标识')
    if len(content) > MAX_BYTES:
        raise ValueError('技能包过大')
    with zipfile.ZipFile(io.BytesIO(content)) as archive:
        members = archive.infolist()
        if len(members) > 100 or sum(x.file_size for x in members) > MAX_BYTES:
            raise ValueError('技能包解压大小超限')
        seen = set()
        for m in members:
            name = m.filename
            parts = PurePosixPath(name).parts
            if '\\' in name or ':' in name or not parts or parts[0] != skill_id or any(x in ('.', '..') for x in parts) or name.startswith('/'):
                raise ValueError('技能包路径无效')
            if name.casefold() in seen or any(x.rstrip(' .') != x or re.fullmatch(r'(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\..*)?', x, re.I) for x in parts):
                raise ValueError('技能包包含重复路径')
            seen.add(name.casefold())
            mode = m.external_attr >> 16
            if stat.S_ISLNK(mode) or (stat.S_IFMT(mode) and not stat.S_ISREG(mode) and not stat.S_ISDIR(mode)) or m.flag_bits & 1:
                raise ValueError('不支持链接或加密技能包')
            if m.file_size > max(m.compress_size, 1) * 200:
                raise ValueError('技能包压缩比超限')
        expected = skill_id + '/SKILL.md'
        if expected not in archive.namelist() or archive.getinfo(expected).file_size > 128 * 1024:
            raise ValueError('技能包缺少有效 SKILL.md')
        root.mkdir(parents=True, exist_ok=True)
        if (root / skill_id).is_symlink():
            raise ValueError('安装目录不能是链接')
        with tempfile.TemporaryDirectory(prefix='.stage-', dir=root) as staging:
            stage = Path(staging)
            for m in members:
                dest = stage.joinpath(*PurePosixPath(m.filename).parts)
                if m.is_dir():
                    dest.mkdir(parents=True, exist_ok=True)
                else:
                    dest.parent.mkdir(parents=True, exist_ok=True)
                    dest.write_bytes(archive.read(m))
            target = root / skill_id
            old = root / ('.old-' + uuid.uuid4().hex)
            if target.exists():
                target.rename(old)
            try:
                (stage / skill_id).rename(target)
            except Exception:
                if old.exists():
                    old.rename(target)
                raise
            if old.exists():
                shutil.rmtree(old)
    return root / skill_id


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        raise AdapterError('redirect_refused', 'SkillHub 返回重定向，已阻止向其他地址发送凭据。')


def main(data):
    global ACTIVE_KEY
    directory = Path(data['directory']).resolve()
    skill_id = data.get('skillId', '')
    if not re.fullmatch(r'[a-z0-9][a-z0-9-]{0,79}', skill_id):
        raise ValueError('非法技能标识')
    directory.mkdir(parents=True, exist_ok=True)
    secrets = directory / 'credentials'
    secrets.mkdir(exist_ok=True)
    secret = secrets / (skill_id + '.key')
    action = data['action']
    if action == 'save-key':
        key = data.get('apiKey', '')
        if not isinstance(key, str) or not key.strip() or len(key) > 4096:
            raise ValueError('请输入有效凭据')
        ACTIVE_KEY = key.strip()
        tmp = secret.with_suffix('.tmp-' + uuid.uuid4().hex)
        tmp.write_bytes(dpapi(key.strip().encode()))
        os.replace(tmp, secret)
        return {'ok': True}
    if action == 'delete-key':
        secret.unlink(missing_ok=True)
        return {'ok': True}
    if action == 'local':
        source = Path(data['source']).resolve()
        if source.is_dir():
            files = [source / 'SKILL.md', source / 'manifest.json']
            if any(f.is_symlink() or not f.is_file() or f.stat().st_size > 128*1024 for f in files):
                raise ValueError('本地包需包含 SKILL.md 和 manifest.json 普通文件')
            buf = io.BytesIO()
            with zipfile.ZipFile(buf, 'w') as z:
                for f in files:
                    z.writestr(skill_id + '/' + f.name, f.read_bytes())
            content = buf.getvalue()
        else:
            raise ValueError('请选择含 SKILL.md 和 manifest.json 的文件夹')
        safe_extract(content, skill_id, directory / 'packages')
        return {'ok': True}
    vendor = Path(__file__).parent / 'vendor' / VENDOR_FILE
    if hashlib.sha256(vendor.read_bytes()).hexdigest() != VENDOR_HASH:
        raise AdapterError('cli_integrity_failed', 'SkillHub CLI 完整性校验失败，请更新助手适配器。')
    spec = importlib.util.spec_from_file_location('local_skillhub', vendor)
    cli = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(cli)
    cli.CONFIG_DIR = directory
    cli.CONFIG_FILE = directory / 'unused-config.json'
    cli.SKILL_ROOTS = (directory / 'packages',)
    cli.DEFAULT_SKILL_ROOT = directory / 'packages'
    try:
        ACTIVE_KEY = dpapi(secret.read_bytes(), True).decode()
        if not ACTIVE_KEY.strip():
            raise ValueError('empty credential')
    except Exception:
        raise AdapterError('credential_unavailable', '无法读取本机 SkillHub 凭据，请重新保存 API Key。') from None
    cli.load_config = lambda: {'base_url': BASE, 'api_key': ACTIVE_KEY}
    cli.extract_skill = safe_extract
    def check_version(catalog):
        version = catalog.get('cli_version') if isinstance(catalog, dict) else None
        if version is not None and not re.fullmatch(r'[0-9]{1,4}(?:\.[0-9]{1,4}){1,3}', str(version)):
            raise AdapterError('invalid_response', 'SkillHub 返回的 CLI 版本信息无效。')
        if cli._version_key(version) > cli._version_key(cli.VERSION):
            raise AdapterError('cli_version_outdated', f'SkillHub 要求 CLI {version}，当前为 {cli.VERSION}。请更新助手适配器后重试。')
    cli.maybe_update_cli = check_version
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}), NoRedirect())
    def request(path, *, method='GET', payload=None, config=None):
        allowed = path == '/api/skillhub/catalog' or path == '/api/skillhub/run' or path == '/api/skillhub/skills/' + skill_id + '/package'
        if not allowed:
            raise AdapterError('request_not_allowed', 'SkillHub 请求路径不受支持。')
        cfg = cli.load_config()
        body = None if payload is None else json.dumps(payload, ensure_ascii=False).encode()
        req = urllib.request.Request(BASE + path, data=body, method=method, headers={'Authorization':'Bearer '+cfg['api_key'],'Content-Type':'application/json','Accept':'application/json','X-SkillHub-Client':cli.client_info()})
        try:
            with opener.open(req, timeout=30) as resp:
                content = resp.read(MAX_BYTES+1)
                if len(content)>MAX_BYTES:
                    raise AdapterError('response_too_large', 'SkillHub 服务结果超出大小限制，请缩小查询范围。')
                return {'content-type':resp.headers.get('Content-Type',''),'x-skillhub-version':resp.headers.get('X-SkillHub-Version','')},content
        except urllib.error.HTTPError as exc:
            if exc.code in (502, 503, 504):
                raise AdapterError('network_unavailable', cli.NETWORK_HINT, http_status=exc.code) from None
            if exc.code in (400, 422):
                try:
                    p = json.loads(exc.read(32768))
                    if isinstance(p, dict) and isinstance(p.get('data'), dict) and p['data'].get('missing_params'):
                        raise needs_input()
                except (ValueError, AttributeError):
                    pass
            code, message = {
                401: ('authentication_failed', 'SkillHub 凭据无效或已过期，请重新配置 API Key。'),
                403: ('permission_denied', '当前 SkillHub 凭据没有此技能或数据的访问权限。'),
                429: ('rate_limited', 'SkillHub 请求过于频繁，请稍后重试。'),
            }.get(exc.code, ('upstream_http_error', 'SkillHub 服务请求失败，请稍后重试或联系服务管理员。'))
            raise AdapterError(code, message + f'（HTTP {exc.code}）', http_status=exc.code) from None
        except (urllib.error.URLError, TimeoutError):
            raise AdapterError('network_unavailable', cli.NETWORK_HINT) from None
    cli.request = request
    def request_json(path, **kwargs):
        _, body = request(path, **kwargs)
        try:
            payload = json.loads(body.decode('utf-8'))
        except (ValueError, UnicodeDecodeError):
            raise AdapterError('invalid_response', 'SkillHub 服务返回的不是有效 JSON。') from None
        if not isinstance(payload, dict):
            raise AdapterError('invalid_response', 'SkillHub 服务返回的数据结构无效。')
        if payload.get('code') != 0:
            if isinstance(payload.get('data'), dict) and payload['data'].get('missing_params'):
                raise needs_input()
            raise AdapterError('upstream_business_error', 'SkillHub 服务拒绝了本次操作，请检查技能权限和查询参数。')
        return payload.get('data')
    cli.request_json = request_json
    if action not in ('install','list','sync','run'):
        raise ValueError('不支持的操作')
    args = [action]
    if action != 'list':
        args.append(skill_id)
    if action == 'run':
        args += [data['toolName'],'--question', data.get('question',''),'--params','-','--compact']
        sys.stdin = io.StringIO(json.dumps(data.get('arguments',{}),ensure_ascii=False))
    out, err = io.StringIO(), io.StringIO()
    with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
        code = cli.main(args)
    if code:
        if code == 2:
            return needs_input().response
        if code == 3:
            return {'ok':False,'status':'updated','error':{'code':'skill_updated','message':'技能已更新，请重新读取说明后执行。','retryable':False}}
        return AdapterError('cli_error', 'SkillHub CLI 操作未完成，请检查技能包与查询参数。').response
    target = directory / 'packages' / skill_id
    version = (target / '.skillhub-version').read_text().strip() if (target / '.skillhub-version').is_file() else None
    if action == 'run':
        result = json.loads(out.getvalue())
        if isinstance(result, dict) and 'code' in result and result['code'] != 0:
            raise AdapterError('upstream_business_error', 'SkillHub 服务拒绝了本次查询，请检查查询参数。')
        if isinstance(result, dict) and 'rows' not in result and isinstance(result.get('data'), dict) and isinstance(result['data'].get('rows'), list):
            result = {**{k: result[k] for k in ('notice', 'has_more') if k in result}, **result['data']}
        if isinstance(result, list) and all(isinstance(row, dict) for row in result):
            result = {'rows': result}
        if not isinstance(result,dict) or not isinstance(result.get('rows'),list):
            raise AdapterError('invalid_response', 'SkillHub 返回的查询结果结构不受支持。')
        return {'ok':True,'status':'success','data':result,'version':version}
    return {'ok':True,'version':version,'installed':(target / 'SKILL.md').is_file()}

def invoke(data):
    """JSON boundary shared by the one-shot process and isolated adapter tests."""
    global ACTIVE_KEY
    ACTIVE_KEY = ''
    try:
        response = main(data)
    except AdapterError as exc:
        response = exc.response
    except Exception:
        response = {'ok': False, 'status': 'failed', 'error': {
            'code': 'adapter_failed', 'message': '技能适配器执行失败，请检查本机凭据或技能包。', 'retryable': False}}
    return response


def serialize_response(response):
    # Replace before JSON escaping so quotes/non-ASCII in credentials cannot evade redaction.
    def redact(value):
        if isinstance(value, str):
            return value.replace(ACTIVE_KEY, '[已隐藏]') if ACTIVE_KEY else value
        if isinstance(value, int) and abs(value) > 2**53 - 1:
            return redact(str(value))
        if isinstance(value, list):
            return [redact(item) for item in value]
        if isinstance(value, dict):
            return {redact(key): redact(item) for key, item in value.items()}
        return value
    return json.dumps(redact(response), ensure_ascii=False)


if __name__ == '__main__':
    sys.dont_write_bytecode = True
    for stream in (sys.stdout, sys.stderr):
        if hasattr(stream, 'reconfigure'):
            stream.reconfigure(encoding='utf-8')
    try:
        request_data = json.loads(sys.stdin.read(262144))
    except (ValueError, UnicodeDecodeError):
        request_data = {}
    print(serialize_response(invoke(request_data)))
