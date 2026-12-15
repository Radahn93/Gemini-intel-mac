# 安全硬化与核验清单

本项目针对桌面 Electron 应用常见高危攻击面实施了系统化加固，并全部配套自动化测试验证。

## 1. Electron Fuses（全部 7 项收紧）

定义于 `scripts/after-pack-sign.js` 的 `FUSE_CONFIG`：

| Fuse 开关 | 配置值 | 安全作用 |
|---|---|---|
| `RunAsNode` | `false` | 禁止通过 `ELECTRON_RUN_AS_NODE=1` 将应用二进制当作任意 Node 解释器运行 |
| `EnableCookieEncryption` | `true` | 强制使用操作系统钥匙串加密本地会话 Cookie 存储 |
| `EnableNodeOptionsEnvironmentVariable` | `false` | 忽略 `NODE_OPTIONS`，阻断环境变量注入 |
| `EnableNodeCliInspectArguments` | `false` | 禁用 `--inspect` / `--inspect-brk` 远程调试参数 |
| `EnableEmbeddedAsarIntegrityValidation` | `true` | 运行时校验 `app.asar` 哈希，防止本地篡改代码注入 |
| `OnlyLoadAppFromAsar` | `true` | 仅允许从经过校验的 `app.asar` 加载应用代码 |
| `GrantFileProtocolExtraPrivileges` | `false` | 剥夺 `file://` 协议的跨域与额外特权（本地 UI 已迁移至 `gemini-ui://app/`） |

## 2. 进程隔离与 IPC 边界

- **BrowserWindow / WebContentsView**：全部启用 `contextIsolation: true`、`nodeIntegration: false`、`sandbox: true`。
- **自定义协议 `gemini-ui://app/`**：仅映射白名单目录 `src/renderer/` 内的静态文件；解析前拒绝含 `..`、`%2e%2e` 或 `\` 的请求并返回 `403`。
- **IPC 来源白名单**：
  - `ipcMain.handle` 仅接受来自 `gemini-ui://app/` 的调用，拦截 `https://`、`http://` 与 `file://`；
  - `gemini:*` 通道（`ipcMain.on`）强制校验 `event.sender === geminiView.webContents`。
- **外链与弹窗保护**：`setWindowOpenHandler` 与导航守卫仅放行 `https:`/`http:`/`mailto:` 外链，直接丢弃 `file:`、`smb:`、`javascript:` 等危险协议。

## 3. macOS Hardened Runtime 与最小化 Entitlements

`build/entitlements.mac.plist` 仅声明 Electron 45 与桌面自动化实际必需的 6 项权限，并同步签入主程序与全部 4 个 Helper 进程：

- `com.apple.security.cs.allow-jit`（V8 JIT 编译）
- `com.apple.security.cs.allow-unsigned-executable-memory`（V8 内存页）
- `com.apple.security.cs.disable-library-validation`（加载嵌套 Electron Framework）
- `com.apple.security.device.audio-input`（Gemini 语音输入）
- `com.apple.security.device.camera`（Gemini 摄像头输入）
- `com.apple.security.automation.apple-events`（Computer Use 执行 macOS JXA）

## 4. 凭据加密、隐私保护与发布校验

- **API Key 加密落盘与钥匙串拒授保护**：通过 `safeStorage.encryptString` 加密后以 `apiKeyEncrypted` 写入 `0600` 权限配置文件，内存中解密使用，旧明文自动迁移；当用户误点「拒绝」钥匙串授权导致解密失败时，主进程进入 `apiKeyLocked` 只读保护态，保留原密文不被窗口缩放或偏好保存覆盖擦除，并在设置页与 Computer Use 抽屉显式提示。
- **归档标题不可逆摘要落盘**：搜索兜底使用的归档标题仅以 128-bit 不可逆哈希（`archivedConversationTitleHashes`: `h:<32hex>`）持久化，加载时自动迁移并清除旧明文字段，磁盘不保留对话标题明文。
- **Computer Use 网络隔离与失败安全**：请求通过独立内存分区会话发送，不携带 `persist:gemini` 的 Google 账号 Cookie；未知 `safety_decision` 一律按人工确认处理，确认弹窗默认焦点落在「拒绝并停止」，以 Retina `devicePixelRatio` 清晰渲染目标区域缩略图与点击准星，并折叠原始归一化参数。
- **发布强校验门禁**：正式发布通过 `GEMINI_REQUIRE_STABLE_SIGNING=1` 阻止签名静默降级为 ad-hoc，并经 `scripts/verify-release.js` 自动复核 7 项 Fuses、12 块 `icon.icns`、全进程 Hardened Runtime 签名及零敏感文件打包。
