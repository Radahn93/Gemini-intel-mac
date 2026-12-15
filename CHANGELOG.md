# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [2.4.3] - 2026-12-15

### Added
- **新增 macOS Universal（`x86_64 + arm64`）双架构原生打包流水线**：新增跨平台 `scripts/build-universal-mac.js`（Linux 使用 `rcodesign macho-universal-create`、macOS 使用 `/usr/bin/lipo` 合成全部 14 个 Fat Mach-O 与双架构 V8 快照），并在 `scripts/verify-release.js` 中补齐双架构切片、双切片 Fuses 与双切片签名核验，现可一键产出同时原生运行于 Apple Silicon（M1–M4）与 Intel Mac 的 `Gemini-2.4.3-universal-mac.zip`。

### Fixed
- **基于真实已登录 Gemini DOM 彻底重写顶栏「展开/收起侧边栏」与「搜索」代理触发（根治 v2.4.0–v2.4.2 所有误触与失效）**：
  - **精确 1 对 1 锁定官方双态组件**：
    - 展开态收起按钮精确锁定 `.sidenav-header-buttons .close-sidenav-button button`（`aria-label="关闭边栏"`、`fonticon="side_nav"`）；
    - 折叠态展开按钮精确锁定 `side-nav-sparkle-button button[data-test-id="side-nav-sparkle-button"]:not([disabled])`（`aria-label="打开边栏"`、`fonticon="side_nav_expand"`，位于 `<chat-app-side-nav-menu-button>` 内，与 `<router-outlet>` 完全独立，任意切换对话均稳定可用）；
    - 状态判定直接读取 `.close-sidenav-button` / `side-nav-sparkle-button button` / `bard-sidenav.sidenav-open` / `bard-sidenav.collapsed` / `chat-app.side-nav-open`。
  - **彻底移除导致误触「折叠会话」的宽泛匹配**：删除 `aria-controls` 正则（原正则误中了 `expandable-section-header` 的 `aria-controls="sidenav-section-content-chats"`「展开/收起“全部”」）、删除 `hasAriaExpanded` 兜底与全页按钮盲扫，并将 `expandable-section`、`conversations-list`、`mat-nav-list`、`chat-window`、`top-bar-actions` 加入硬隔离黑名单；
  - **0ms 精准隐去重复按钮与「下载应用」**：仅通过纯 CSS 隐藏 `.sidenav-header-buttons :is(.search-button, .close-sidenav-button) button`（完整保留折叠迷你栏的 `✦` Sparkle 图标与分组标题），同步在 0ms CSS 中加入 `<desktop-get-app-button>` 与 `.lumi-symbols` / `<gem-icon>` 图标保护，并为自定义宽度规则补齐 `:not(.collapsed)` 防干扰。

## [2.4.2] - 2026-12-15

### Fixed
- **彻底修复切换不同对话时顶栏「展开/收起侧边栏」按钮失效的 6 项深层缺陷**：
  - **消除双点抵消（核心原因）**：将 `triggerWebSidebarToggle()` 校验窗口由 120ms 放宽至 280ms，并同时检测 `sidebarRoot` 宽度变化、折叠类变化与 `aria-expanded` 翻转，防止切换对话期间 Intel Mac 正在渲染新会话时误判首击未生效而自动补点次优候选导致「收起又立刻弹开」；新增连续点击定时器防重入，并记住最近验证生效的真实开关节点（`lastWorkingToggleBtn`）；
  - **修复移出视口后的自残打分**：在给按钮挂载 `data-gi-moved-btn` 前先记录其原始坐标 `data-gi-orig-top` / `data-gi-orig-left`，避免外层包装容器因脱离文档流塌陷成 `0×0` 后被 `getButtonAnchorRect` 回落为 `{ top: 9999 }` 扣掉 `-150` 分；同时不再因 `<bard-sidenav-content>` 在切换对话时短暂带 `aria-hidden="true"` 误判宿主不可见；
  - **消除远层祖先 `data-test-id` 与 `className` 误杀**：仅对按钮自身及直接自定义父组件字段执行 `NEW_CHAT_OR_NAV_RE` 拦截，绝不因任意 CSS 类名或远层容器的 `home`/`logo`/`brand` 字段误杀合法侧栏开关；
  - **修复 `rightCluster` 漏配与扩展语义覆盖**：顶部双按钮兜底配对纳入已标记的 `search` 按钮原始坐标作锚点（解决搜索按钮先被标记后仅剩 1 个按钮导致兜底永远跳过的问题），并补全「收起侧栏 / 展开左侧栏 / 折叠菜单 / Collapse menu / Expand menu」及 `aria-controls` / `svgicon` / `aria-labelledby` 识别；
  - **SPA 路由切换主动同步**：`main.js` 在 `did-navigate-in-page` 发生时向 `gemini-preload.js` 发送 `gemini:route-changed`，切换对话后立即重检 `sidebarRoot` 与顶栏按钮标记；若极端情况下仍全部未生效，自动回滚折叠态并输出无隐私摘要日志便于即时排查。

## [2.4.1] - 2026-12-15

### Fixed
- **修复进入对话后点击顶栏「展开/收起侧边栏」失效且误触发「发起新对话」的 bug**：
  - 彻底禁止侧边栏开关命中任何带真实跳转 `href` 的 `<a>` 链接（如 `<a href="/app">` Gemini Logo / 发起新对话）、嵌套在 `<a>` 内的按钮、临时对话、对话操作菜单及含宽泛字眼的非侧栏按钮，并收紧 `SIDEBAR_TOGGLE_RE` 语义匹配规则；
  - 将原先按 DOM 顺序盲取首项改为按 `data-test-id` / 图标名 / 精确标签 / 宿主可见性 / 展开或收起态 / 位置进行综合评分排序（`scoreSidebarToggleCandidate`），并在每次同步与点击前复核已标记节点（自动解除 Angular 复用 DOM 后的错误标记）；
  - 将 `[data-gi-moved-btn]` 由 `display: none` 改为移出视口隐身（保留非零尺寸与 `offsetParent`，确保 Angular 监听与宿主容器可见性判定在跨会话切换后始终稳定），并补充次优候选自动兜底。

## [2.4.0] - 2026-12-15

### Changed
- **Antigravity 风格 App 顶部栏控制组**：将原左侧边栏顶部的「展开/收起侧边栏」「回到首页」「搜索对话内容」3 个按键迁入主窗口 52px 顶部栏左侧（紧邻 macOS 红黄绿交通灯），并新增「后退（`←`）」「前进（`→`）」按钮，统一采用 Antigravity 同款扁平无边框单色线性图标风格：
  - 侧边栏开关图标随侧栏展开/收起实时切换左栏实心/空心状态；
  - 后退 / 前进按钮实时跟踪 Angular SPA 路由与页面历史（`did-navigate` / `did-navigate-in-page`），无可用历史时自动淡灰禁用；
  - 自动隐藏网页左侧栏顶部重复的搜索与侧边栏开关按钮，点击顶栏按键无缝代理触发原生功能（侧栏收起态搜索自动兜底跳转 `/search`）并自动聚焦输入框。

## [2.3.2] - 2026-12-15

### Fixed
- **修复点开搜索图标后放大镜再次退化为截断英文 `search`（`earc`）的 v2.3.0 回归**：
  - 彻底移除 `buildIconChildInheritCss()` 中强制子元素 `font-family: inherit !important` 的规则（该规则在 `<gds-icon>`/`<bard-icon>`/`[class*="gds-icon"]` 包裹 `<span class="google-symbols">search</span>` 时，会用父级 SF Pro 覆盖子节点的 Google Symbols 字体）；
  - 在 `buildNonIconSelector()` 中恢复对精确图标容器与 Angular Material icon-button 后代（`mat-icon *`、`bard-icon *`、`gds-icon *`、`.google-symbols *`、`[role="img"] *`、`[mat-icon-button] *`、`.mat-mdc-icon-button *`、`[data-gi-icon="1"] *`）的 0ms 保护，同时坚持**零 `[class*="..."] *` 模糊子串祖先回溯**以保留 N8 性能收益；
  - 修复 `probeAndProtectIconElement()` 在父节点命中图标字体时误删叶节点 `data-gi-icon="1"` 的缺陷，并修正 `protectIconFonts()` 跳过 `.closest(...)` 及含空 ripple 子节点（`childElementCount > 0`）图标元素的问题；
  - 在 `MutationObserver` 中补充监听新增图标连字文本节点（`nodeType === 3`），并在点击搜索按钮后同步扫描搜索对话框容器。

## [2.3.1] - 2026-12-15

### Added
- **可选「后台不休眠」设置开关**：在偏好设置「外观与性能」卡片新增 `keepAliveInBackground` 开关（默认关闭以兼顾 Intel MacBook 续航；开启后即时生效、无需重启，动态调用 `geminiView.webContents.setBackgroundThrottling(false)` 关闭网页视图后台节流，显著提升 Mac mini 等桌面端久置后的唤起响应速度）。

## [2.3.0] - 2026-12-15

### Fixed
- **N8 后台闲置后唤起卡顿（602 次强制布局 → ≤ 2 次）**：修复 `protectIconFonts` 将 CSS 伪元素默认关键字 `none` 误判为图标连字的缺陷（新增 `cssStringContent` 严格仅认带引号的伪元素字符串）；窗口隐藏期间停止积压 `pendingAddedNodes`，恢复可见后通过 `visibilitychange` + `requestIdleCallback` 分片刷新；消除 `buildNonIconSelector()` 中 25 组 `:not(... *)` 祖先回溯选择器并改用正向直接子选择器 `> :is(span, div)`；侧栏对话行跳过无关推广与图标扫描。
- **N2 钥匙串拒绝一次导致 API Key 永久清空**：解密失败或 `safeStorage` 暂不可用时，在内存中保留磁盘原密文 `apiKeyEncrypted`，后续保存窗口大小或常规配置时原样写回绝不清空；设置页、Computer Use 面板与启动报错均明确提示「钥匙串未授权，Key 暂不可用」。
- **N3 `⌘F` 页内查找 `findNext` 语义写反**：对齐 Electron `FindInPageOptions.findNext`（对应 Chromium `new_session`），首次输入传 `true`，同一关键词回车 / 上下箭头续查传 `false`。
- **N1 + N5 搜索范围与摘要误藏修复**：搜索范围严格限定为带搜索语义的容器、搜索框及 `/search` 路由（不再误扫重命名弹窗与 Gems 编辑页）；无 ID 搜索行仅提取主标题元素比对，彻底杜绝摘要高亮 `<span>` 导致误藏无关对话。
- **N6 旧版 `title:` 归档键自动清理**：检测到旧版 `title:` 键时自动清理并持久化，提示不再每次启动重复弹出。
- **N7 流式回答主线程开销优化**：`MutationObserver` 在 `mut.target` 层直接跳过对话正文内部变动，消除流式回答时的冗余 rAF 排队。
- **UI 细节打磨（4 项）**：确认卡片缩略图适配 Retina `devicePixelRatio` 并压缩至 `120px` 高避免挤压日志；原始归一化参数收进可折叠「查看原始参数」详情区；「设置与帮助」浮层拆分为独立的「发送反馈 ↗」与「打开原版网页设置」。

### Security
- **已归档标题不可逆哈希化**：配置中由明文 `archivedConversationTitles` 升级为 128-bit 不可逆哈希 `archivedConversationTitleHashes`（自动迁移旧明文），本地配置零明文对话标题落盘。
- **N4 稳定签名强制开关与自动化验包**：`scripts/after-pack-sign.js` 新增 `GEMINI_REQUIRE_STABLE_SIGNING=1`（缺固定证书直接中止构建，禁止静默回退 ad-hoc；macOS 与 Linux 若配 P12 均统一走 `rcodesign` 签出相同 Designated Requirement）；新增 `scripts/verify-release.js` 自动核验 Info.plist、7 项 Fuses、主程序 + 4 Helper 签名与 Entitlements、12 块 Apple 规范 `icon.icns` 及 ZIP 零证书泄漏。

## [2.2.5] - 2026-12-14

### Fixed
- **搜索栏「已归档」角标与右侧日期重叠**：通过 `Range.getBoundingClientRect()` 实测搜索结果行右侧日期文字的精确边界（`computeSearchArchiveBadgeMetrics`），将「已归档」角标动态置于日期左侧；短日期（如「今天 / 昨天 / 2天」）按最小列宽垂直对齐成列，长日期自动左移保留 10px 间距，多行摘要自动对齐日期中线，超长标题自动触发右缘渐隐遮罩。

## [2.2.4] - 2026-12-14

### Fixed
- **搜索功能中已归档对话仍可见 / 可搜到**：将本地归档隐藏扩展至搜索弹窗（`.cdk-overlay-pane` / `[role="dialog"]`）、内嵌搜索面板及 `/search` 独立搜索页。
- 在 `MutationObserver` 微任务阶段实现 0 帧同步隐藏，并为激活的搜索容器挂载独立作用域观察者（兼容 Angular 就地复用 DOM）。
- 优先按对话唯一 ID（`href` / `jslog` / `data-id`）精准判定；对无 DOM ID 的纯点击行，引入持久化 `archivedConversationTitles`（随取消归档自动清理）与 `extractRawCleanText`（无缝拼接 `<mark>`/`<b>` 搜索高亮）进行无歧义标题兜底。

## [2.2.3] - 2026-12-14

### Fixed
- **点击搜索图标后放大镜退化为截断英文 `earc`（`search`）**：统一扩展 `buildNonIconSelector()`，在 Antigravity 字体、侧栏去加粗及自定义字号规则中完整排除全部 Material / Google / GDS 图标标签、类名、属性、`[role="img"]`、Angular Material 图标按钮及其后代节点。
- 新增运行时自愈图标字体保护（`probeAndProtectIconElement` / `protectIconFonts`），对混淆类名及 `::before` 伪元素连字自动探查原生计算字体并挂载 `data-gi-icon="1"` 永久放行。

## [2.2.2] - 2026-12-14

### Fixed
- **macOS 系统设置中小尺寸应用图标显示花屏噪点**：按 Apple `iconutil` 精确 12 块规范重制 `assets/icon.icns`（`s8mk`/`is32`/`l8mk`/`il32` PackBits RGB + 8-bit Alpha 掩码与 `ic07`–`ic14` PNG），移除非规范 `icp4`/`icp5`/`icp6` PNG 块并新增单元测试门禁。

## [2.2.1] - 2026-12-14

### Fixed
- **修复 `GrantFileProtocolExtraPrivileges: false` 导致本地 UI 资源被 CSP 拦截的回归**：通过 `protocol.registerSchemesAsPrivileged` 与 `protocol.handle('gemini-ui', ...)` 将外壳、设置页与本地弹层全量迁移至标准安全自定义协议 `gemini-ui://app/`（带 `403` 路径穿越防护），并将 `ipcMain.handle` 严格收紧至 `gemini-ui://app/`。

## [2.2.0] - 2026-12-14

### Security
- 升级 Electron 至 `45.7.0`，接入 `@electron/fuses 2.1.3` 收紧全部 7 项安全熔丝。
- 为主程序与全部 4 个 Helper 进程统一开启 Hardened Runtime（`CodeSignatureFlags(RUNTIME)`）与最小化 6 项 `build/entitlements.mac.plist`，支持固定自签名证书保持跨版本 TCC 权限稳定。
- 使用 Electron `safeStorage`（macOS 钥匙串）加密持久化 API Key，支持旧明文自动迁移。
- 移除运行期自重签逻辑（防止破坏嵌入式 ASAR 完整性校验）。

### Added
- 顶部工具栏内置 `⌘F` 页内查找条（`findInPage`），支持 `⌘[` / `⌘]` 及触控板左右滑历史导航。
- 设置页新增可视化快捷键录制、外观即时保存（`app:save-appearance`）、去重操作按钮与自动态置灰滑块。
- Computer Use 确认卡片默认聚焦「拒绝并停止」，并附带目标点击坐标红色准星缩略图预览。
- 持久化多显示器窗口坐标 `windowBounds.x/y`，本地弹层支持副屏工作区定位与动态高度自适应。

### Fixed
- 修复对话归档 `⋮` 菜单跨对话串台（B1）、对话行 `⋮` 被「更多」浮层误劫持（B2）、同名对话误归档（改为仅认稳定 `id:`，B4）。
- 合并多处重复 `MutationObserver` 为统一 rAF 批处理观察者，侧栏归档改为增量更新，消除 `inspectPromoElement` 的强制布局回流。
- 移除绕过 Chromium GPU 黑名单的风险启动参数。

## [2.1.0] - [2.1.3] - 2026-12-14

### Added
- 新增本地「对话归档」功能：在对话 `⋮` 菜单注入「归档对话 / 取消归档」，在侧栏 `▽` 筛选菜单注入「归档」开关与计数徽标。

### Fixed
- 实现同级原生菜单项实测像素级对齐（图标中轴、文字左缘、真实文本节点字号、36pt 统一行高与弹窗 `scaleX` 动画补偿）。
- 修复最窄侧栏（196px）下「已归档」角标与标题碰撞：采用纯 CSS `mask-image` 右缘平滑渐隐，悬停或展开 `⋮` 时角标自动淡出让位。

## [2.0.0] - [2.0.4] - 2026-12-14

### Added
- 左侧栏分界线升级为 Antigravity 风格可左右拖拽调节（`196–600px`，悬停 3px 主题蓝条、双击复位、自动持久化）。
- 接入 `rcodesign` + `afterPack` 实现 Linux 交叉打包自动签名，内置屏幕录制注册与一键修复权限引导。
- 首帧 `sendSync` 零延迟初始偏好注入、纯 CSS 零闪烁对话区独立缩放（排除侧栏与底部输入框）、零帧隐藏「下载应用」。

### Fixed
- 修复双滑块未保存预览互相回弹；保存设置后保持窗口开启便于连续微调。
- 嵌入式「回到首页」按钮改用纯 SVG DOM API 满足 Google Trusted Types CSP，并在窄栏接近 Logo 时自动渐隐防重叠。

## [1.0.0] - [1.9.0] - 2026-12-14

### Added
- 为 Intel Mac (`x86_64`) 构建原生 Electron 客户端，承载 `gemini.google.com` 并集成 Desktop Computer Use（纯 macOS JXA + CoreGraphics）。
- 移除冲突的 UA 伪装解决 Google 登录风控拦截，新增独立窗口 Firefox 兼容登录模式。
- 统一纯净扁平化深浅主题、Antigravity 字体与渲染、0ms 本地原生弹层、侧栏嵌入式首页图标、菜单栏托盘常驻与全局快捷键。
