# 系统架构与工程实践

本文档说明 **Gemini Desktop for Intel Mac** 的进程架构、模块职责、IPC 边界与关键工程实践。

## 1. 进程与通信拓扑

```mermaid
flowchart LR
    subgraph Main["主进程 (src/main/)"]
        M["main.js<br/>窗口 / 视图 / 菜单 / 托盘 / gemini-ui:// 协议 / IPC"]
        C["config.js<br/>白名单校验 + safeStorage 加密 + 0600 原子写盘"]
        B["browser-identity.js<br/>登录态识别与 Firefox 兼容模式"]
        A["computer-use-agent.js<br/>@google/genai Interactions API"]
        O["macos-automation.js<br/>JXA + CoreGraphics + screencapture"]
    end

    subgraph Shell["主窗口外壳 (gemini-ui://app/shell.html)"]
        SH["shell.html / shell.js / shell.css<br/>52px 扁平顶栏（Antigravity 5 键） + ⌘F 查找条 + Computer Use 抽屉"]
        PR["preload.js<br/>contextBridge (window.geminiIntel)"]
    end

    subgraph Web["Gemini 网页视图 (WebContentsView)"]
        GW["https://gemini.google.com/app<br/>persist:gemini 独立会话分区"]
        GP["gemini-preload.js<br/>隔离世界注入 (零全局暴露 / 无 innerHTML)"]
    end

    subgraph Pop["辅助窗口 (gemini-ui://app/)"]
        ST["settings.html / js / css<br/>偏好设置（外观即时保存 + 快捷键录制）"]
        AP["account-popover.html / js / css<br/>0ms 本地弹层（多屏定位 + 动态高度）"]
    end

    SH <-->|"ipcMain.handle (仅放行 gemini-ui://app/)"| M
    ST <-->|"ipcMain.handle"| M
    AP <-->|"ipcMain.handle"| M
    GP <-->|"ipcMain.on / sendSync<br/>(校验 event.sender)"| M
    M --> C
    M --> B
    M --> A --> O
```

## 2. 模块职责划分

| 模块 | 职责 |
|---|---|
| `src/main/main.js` | 应用生命周期、`gemini-ui://app/` 协议注册与路径穿越防护、主窗口/设置窗/弹层管理、多显示器坐标持久化、`WebContentsView` 管理（含可选「后台不休眠」动态切换 `setBackgroundThrottling`）、`⌘F` 页内查找与历史导航、权限检查、IPC 路由 |
| `src/main/gemini-preload.js` | 运行于 `gemini.google.com` 隔离世界：零帧首屏偏好同步、配色采样、Antigravity 字体与零回流双层图标保护（`cssStringContent` + O(1) CSS 排除 + 隐藏防积压分片唤醒）、可拖拽分界线（`196–600px`）、嵌入式首页图标、纯 CSS 对话区独立缩放、零帧去除「下载应用」、0ms 本地弹窗拦截、统一 rAF 批处理观察者（跳过流式正文与对话行扫描）、侧边栏与搜索全同步归档（128-bit 标题哈希兜底 + 日期列自动避让 + 窄栏渐隐） |
| `src/main/config.js` | 配置白名单清洗、macOS 钥匙串 `safeStorage` 加密（拒授保密文防擦除 `apiKeyLocked`）、旧明文自动迁移、归档标题 128-bit 不可逆哈希（`archivedConversationTitleHashes`）、原子写盘（`0600`） |
| `src/main/preload.js` | 通过 `contextBridge` 仅向 `gemini-ui://app/` 页面暴露最小化安全接口 |
| `src/main/browser-identity.js` | Google 登录页与风控拒绝页检测、安全外链协议白名单、Firefox 兼容登录模式 UA 与请求头改写 |
| `src/main/computer-use-agent.js` | `@google/genai` Interactions API 代理循环、独立内存会话 fetch 桥接、中断竞速、超时、失败安全 `safety_decision` 与确认目标缩略图预览 |
| `src/main/macos-automation.js` | 纯 macOS 原生自动化（JXA + CoreGraphics + `screencapture`），零原生编译依赖 |
| `scripts/after-pack-sign.js` | 打包后钩子：收紧 7 项 Electron Fuses，在 macOS/Linux 完成 Hardened Runtime + Entitlements 递归签名（支持统一 `rcodesign`+P12 与 `GEMINI_REQUIRE_STABLE_SIGNING=1` 强校验门禁） |
| `scripts/verify-release.js` | 自动化发布验收脚本：校验 `Info.plist`、7 项 Fuses、12 块 `icon.icns`、主程序与 4 个 Helper 签名及权限、ZIP 完整性与零敏感文件泄露 |

## 3. 关键工程设计要点

### 3.1 `gemini-ui://app/` 安全自定义协议
在 Electron Fuses 关闭 `GrantFileProtocolExtraPrivileges` 后，`file://` 页面会退化为不透明源（`opaque origin`），导致严格 CSP（`default-src 'self'`）拦截同目录脚本和样式。项目通过 `protocol.registerSchemesAsPrivileged` 与 `protocol.handle('gemini-ui', ...)` 托管全部本地 UI 资源，并在 URL 解析前拦截 `..` 与 `\` 返回 `403`，兼顾最高等级 Fuses 硬化与本地 UI 正常渲染。

### 3.2 Google Trusted Types CSP 兼容
`gemini.google.com` 启用了 `require-trusted-types-for 'script'`。`src/main/gemini-preload.js` 全程禁止 `.innerHTML` / `.outerHTML` / `insertAdjacentHTML`，所有 DOM 与 SVG 图标均使用标准 DOM API 与 `createElementNS` 创建，并由单元测试持续门禁。

### 3.3 双层图标字体保护与闲置唤醒优化
统一字体栈（SF Pro + 苹方）若使用 `!important` 覆盖 `button` / `a` / `span` / `div`，极易误伤 Google Symbols / Material Symbols 连字字体（导致放大镜等图标退化为截断英文 `earc`）。项目采用「O(1) CSS 排除选择器 `buildNonIconSelector()` + 运行时零误判自愈探针 `probeAndProtectIconElement`」双层防护：
- **零误判伪元素读取**：通过 `cssStringContent()` 仅将带引号的 CSS 字符串视为有效伪元素内容，避免 `content: none` 被误判为连字导致强制回流风暴；
- **无回溯模糊扫描的 0ms 图标保护**：`buildNonIconSelector()` 排除全部 25 类图标标签/类名/属性及精确图标容器/icon-button 后代（绝不使用 `[class*="..."] *` 模糊子串祖先回溯，亦绝不强制 `font-family: inherit !important`）；运行时探针对已由 CSS 保护的图标零 DOM 写入直接放行，仅对漏网的混淆图标自愈并同时在父/叶节点保留 `data-gi-icon="1"`；
- **后台防积压与分片唤醒**：页面不可见（`document.hidden`）期间不积压 `pendingAddedNodes`，恢复可见后在 `visibilitychange` 中通过 `requestIdleCallback` 分片扫描，并在流式回复期间于 `mut.target` 级直接跳过正文区域 DOM 变更。

### 3.4 侧边栏与搜索全同步本地归档
- **唯一标识优先**：侧边栏严格仅按稳定对话 ID（`id:<chatId>`）匹配，杜绝同名对话误隐藏；启动时自动清理历史 `title:` 遗留键并写回持久化配置，保证升级提示仅弹出一次；
- **搜索 0 帧屏蔽与严格范围界定**：通过 `isSearchInputElement()` 严格区分真正的搜索框与重命名/Gems 等普通弹窗；在 `MutationObserver` 微任务阶段（绘制前）同步标记并挂载作用域观察者兼容 Angular 就地复用 DOM；
- **无明文隐私兜底与零摘录误伤**：当搜索行缺少 DOM ID 时，仅提取结果行主标题节点（绝不回退扫描正文摘录/高亮片段），经纯 JS 128-bit 不可逆哈希 `hashArchiveTitle()`（`h:<32hex>`）与本地 `archivedConversationTitleHashes` 比对，磁盘不落盘任何对话标题明文；
- **日期列自动避让**：使用 `Range.getBoundingClientRect()` 实测搜索结果行右侧日期文字的精确像素位置，将「已归档」角标置于日期左侧并按最小列宽垂直成列，长日期自动左移，超长标题右缘平滑渐隐。

### 3.5 Apple 规范 12 块 `icon.icns`
macOS `IconServices` 在系统设置等 16×16 / 32×32 小图标位置会将 `icp4`/`icp5` 按传统原始像素解码，若误写入 PNG 字节流会导致花屏噪点。项目 `assets/icon.icns` 严格对齐 Apple `iconutil` 的 12 块结构（`s8mk`/`is32`/`l8mk`/`il32` + `ic07`–`ic14`），并由单元测试固化校验。
