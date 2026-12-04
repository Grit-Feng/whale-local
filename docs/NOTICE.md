# NOTICE · 署名与第三方许可

本文件是 [LICENSE](../LICENSE) 的补充说明，用于记录署名要求和第三方组件许可。若本文件与 LICENSE 冲突，以 LICENSE 中的法律条款为准。

## 本地版本

- 定制与维护署名：**grit**。
- 项目：`whale-local`；应用显示名称仍待确认。
- 许可：**GNU Affero General Public License v3.0 only（AGPL-3.0-only）**。
- 当前实现：简洁桌面 WPF 界面、IP 形象展示占位、应用发布者/维护者元数据、网站维护者署名和开发文档。

分享本项目或其修改版本时，请保留 [LICENSE](../LICENSE)、本 `NOTICE.md` 和版权声明。AGPL-3.0 还要求：分发修改版、或让用户通过网络使用修改版时，必须提供完整对应的源代码。

## 1. 图标与角色

- 当前 `launcher/Assets/app.png`、`launcher/Assets/app.ico` 与 `website/images/launcher-icon.png` 由用户提供的半身 IP 图片 `assets/branding/ip-character.png` 裁剪、缩放而成。
- IP 素材的具体权利与使用范围以用户提供的授权为准。

## 2. 第三方组件

以下组件不属于本项目原创部分，分别适用其原有许可证：

| 组件 | 位置 | 许可证 / 说明 |
| --- | --- | --- |
| wechatauto-replica 1.2.9 | `vendor/wechatauto/` | Apache-2.0；许可证原文见 `vendor/wechatauto/dist-info/licenses/LICENSE` |
| wxauto | 上游项目 | Apache-2.0；`wechatauto-replica` 的 4.x 复刻来源 |
| VB-CABLE | 安装包内的官方安装程序 | VB-Audio Donationware；按官方条款使用 |
| Noto Sans SC | `website/fonts/` | SIL Open Font License 1.1；许可证见该目录 |
| Node.js / Python / .NET 运行时 | `runtime/`、安装包 | 各自项目的许可证；随安装包按原条款分发 |
| DeepSeek Harness 核心 0.2.2-rc.5 / Cordis 4.1.0 | `runtime/dsh/` | MIT；版权和许可证见各包 LICENSE，依赖锁定信息见 runtime-manifest.json |
| AJV 8.20.0 | `runtime/dsh/node_modules/ajv/` | MIT；许可证见该包 LICENSE，传递依赖保留各自许可证 |

如果你再分发本项目，请同时保留上述第三方组件的许可证和版权声明。

## 3. 商业使用

AGPL-3.0 允许商业使用，不需要额外交费。但如果你分发修改版，或让用户通过网络使用修改版，必须按 AGPL-3.0 提供完整对应的源代码。

请勿在公开渠道发送 API Key、聊天记录或其他敏感信息。
