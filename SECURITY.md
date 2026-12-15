# Security Policy

## 支持的版本

| 版本 | 安全更新支持 |
|---|---|
| `2.2.x` | 支持 |
| `< 2.2.0` | 不再维护，建议升级至最新 `2.2.x` |

## 内置安全防线

本项目默认启用以下多层安全隔离机制：

- **Electron Fuses（全量收紧）**：禁用 `RunAsNode`、`NODE_OPTIONS`、`--inspect`、`GrantFileProtocolExtraPrivileges`，启用 `EnableCookieEncryption`、`EnableEmbeddedAsarIntegrityValidation` 与 `OnlyLoadAppFromAsar`。
- **渲染器与协议隔离**：`contextIsolation: true`、`sandbox: true`、`nodeIntegration: false`；本地 UI 托管于特权安全自定义协议 `gemini-ui://app/`（含路径穿越 `403` 防护），全部 `ipcMain.handle` 严格校验调用源。
- **凭据加密与会话隔离**：Computer Use API Key 使用 Electron `safeStorage`（macOS 钥匙串）加密落盘；Computer Use 网络请求走独立内存会话，不携带 Google 账号 Cookie。
- **macOS Hardened Runtime**：主程序与全部 4 个 Helper 进程统一开启 `RUNTIME` 标志与最小化 6 项 Entitlements，防范 DYLD 注入。
- **外链协议白名单**：拦截非 `https:`/`http:`/`mailto:` 协议，防止网页触发 `file:`/`smb:` 等危险 URI。

## 报告安全漏洞

如果你发现了潜在的安全隐患（如 IPC 越权、协议绕过、路径穿越、命令注入或敏感信息泄露），请**不要**在公开 Issue 中直接披露利用细节：

1. 请通过 GitHub **Security Advisories（Private vulnerability reporting）** 私密提交报告；
2. 报告中请尽量包含受影响版本、复现步骤、潜在影响及修复建议；
3. 我们将在收到报告后尽快确认响应，并在修复发布后致谢报告者。
