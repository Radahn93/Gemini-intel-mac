# Gemini Desktop for Intel Mac (`x86_64`)

[![Version](https://img.shields.io/badge/version-2.4.3-blue.svg)](./CHANGELOG.md)
[![Platform](https://img.shields.io/badge/macOS-Universal%20x86__64%20%2B%20arm64-black.svg?logo=apple)](#安装与升级)
[![Electron](https://img.shields.io/badge/Electron-45.7.0-47848F.svg?logo=electron)](./package.json)
[![Tests](https://img.shields.io/badge/tests-79%20passing-brightgreen.svg)](#开发与测试)
[![License: MIT](https://img.shields.io/badge/License-MIT-green.svg)](./LICENSE)

面向 **Intel Mac (`x86_64`)** 打造的原生质感 Google Gemini 桌面客户端，基于 Electron `45.7.0` 与官方 `@google/genai` Interactions API 构建。既可以直接免 API Key 使用官方 `gemini.google.com` 全部能力，也集成了纯净扁平桌面交互、本地对话归档（侧边栏 + 搜索全同步）、页内查找与 **Desktop Computer Use** 桌面自动化能力。

> **为什么需要这个项目？**  
> Google 官方 macOS `Gemini.app` 仅提供 Apple Silicon (`arm64`) 架构二进制，Intel 芯片 Mac（含黑苹果及传统 Intel MacBook / iMac）无法原生运行。本项目为 Intel Mac 提供开箱即用、持续加固的桌面客户端方案，同时支持在 macOS 原生构建或在 Linux 上通过 `rcodesign` 交叉签名打包。

---

## 核心特性

### 1. 官方 Gemini 网页内核（免 API Key）
- 直接承载 `https://gemini.google.com/app`，完整保留对话历史、生图、Canvas、Deep Research、Gems 等官方能力，独立持久化会话分区（`persist:gemini`）。
- **原生登录模式（默认）**：不做矛盾的 User-Agent 伪装，配合最新 Electron 45.7.0 内核通过 Google 登录校验。
- **兼容登录模式（备用）**：提供独立窗口 Firefox 兼容模式（自动剥离冲突的 `Sec-CH-UA*` 请求头），登录完成后自动同步回主界面。

### 2. 纯净原生桌面体验
- **Antigravity 同款极简扁平 UI 与字体渲染**：统一使用 macOS 系统字体栈（`SF Pro Text` + `PingFang SC` + `SF Mono`）与抗锯齿渲染，并内置静态 CSS + 运行时自愈双层图标字体保护，确保 Material / Google Symbols 图标连字始终清晰无退化。
- **Antigravity 风格顶栏导航与控制组**：主窗口 52px 顶栏左侧紧邻交通灯提供无边框单色线性 5 键控制组（侧边栏开关 `[■| ]` 实心/空心联动、实时灰态感知的后退 `←` / 前进 `→`、回到首页 `🏠`、原生搜索 `🔍`），自动隐去网页侧栏顶部重复按钮，保持侧栏极简无遮挡。
- **可拖拽侧边栏分界线（`196px`–`600px`）**：悬停高亮 3px 主题蓝条、60fps 无滞后拖拽、松手持久化、双击恢复默认宽度。
- **零闪烁对话区独立缩放（50%–200%）**：基于 `document-start` 同步偏好注入与纯 CSS 独立缩放，仅缩放右侧对话内容，严格排除左侧边栏与底部输入框。
- **0ms 本地原生扁平弹层**：将账号卡片与侧边栏「更多 / 设置 / 自定义」慢加载网页浮层转为毫秒级本地原生弹层，支持多显示器工作区定位与动态高度自适应。
- **本地对话归档（侧边栏 + 搜索全同步）**：
  - 在任意对话 `⋮` 菜单点击「归档对话 / 取消归档」，在顶部 `▽` 筛选菜单通过「归档」开关一键显隐；
  - 默认隐藏时，**侧边栏列表、搜索弹窗「近期对话」与关键词搜索结果全部同步屏蔽**，既看不见也搜不到；
  - 开启「归档」开关后，侧边栏采用窄栏 `mask-image` 右缘平滑渐隐，搜索栏自动实测右侧日期边界并将「已归档」角标对齐成列，绝不与日期重叠。
- **快捷效率与性能工具**：`⌘F` 工具栏页内查找、`⌘[` / `⌘]` 及触控板左右滑历史导航、菜单栏常驻托盘、区域截图提问、剪贴板速发、零帧去除「下载应用」推广按钮，以及可选的**「后台不休眠」**开关（默认关闭保续航，插电桌面端可一键关闭网页视图后台节流实现即时热唤起）。

### 3. Desktop Computer Use（桌面操控）
- 基于官方 `@google/genai` Interactions API（`computer_use`），纯 macOS 原生实现（JXA + CoreGraphics + `screencapture`），**零原生 C++ 编译依赖**。
- 支持点击 / 双击 / 三击 / 右键 / 中键、分步拖拽、滚轮、组合键及中文剪贴板无损恢复粘贴。
- **安全机制**：API 请求走独立内存会话（不携带 Google 账号 Cookie）、API Key 经 macOS 钥匙串 `safeStorage` 加密存储、失败安全 `safety_decision` 策略、确认弹窗附带点击目标区域红色准星缩略图且默认聚焦「拒绝并停止」、`⌘⇧Esc` 毫秒级全局急停。

### 4. 安全硬化与规范打包
- 全量收紧 **7 项 Electron Fuses**（禁用 `RunAsNode` / `NODE_OPTIONS` / `--inspect` / `file://` 额外特权，启用 Cookie 加密、嵌入式 ASAR 完整性校验、仅从 ASAR 加载）。
- 本地外壳、设置页与弹层统一运行于自定义特权安全协议 **`gemini-ui://app/`**（内置严格路径穿越 `403` 防护），`ipcMain.handle` 仅放行 `gemini-ui://app/` 调用方。
- 主程序与全部 4 个 Helper 进程统一启用 **Hardened Runtime** + 最小化 6 项 [`entitlements.mac.plist`](./build/entitlements.mac.plist)，支持固定自签名证书使 macOS TCC 权限跨版本持久保留。
- 严格遵循 Apple `iconutil` 12 块规范构建 [`assets/icon.icns`](./assets/icon.icns)，彻底杜绝系统设置中小图标花屏。

---

## 安装与升级（Intel & Apple Silicon Mac）

1. 从 [Releases](../../releases) 下载对应架构安装包并解压，将 `Gemini.app` 拖入 `/Applications`（应用程序）：
   - **双架构通用版（推荐，支持 Apple Silicon M1–M4 与 Intel Mac 原生运行）**：`Gemini-x.x.x-universal-mac.zip`
   - **Intel 专用精简版（仅 `x86_64`）**：`Gemini-x.x.x-mac.zip`
2. 如为首次运行未公证应用，在终端执行一次解除隔离属性：
   ```bash
   xattr -cr "/Applications/Gemini.app"
   ```
3. 如使用区域截图提问或 Computer Use，请在偏好设置或 Computer Use 面板点击「去授权」，在 **系统设置 → 隐私与安全性** 中勾选 **辅助功能** 与 **屏幕录制** 后重启应用。
   - 若升级旧版后系统仍提示未授权，可点击面板内置的 **「修复权限」** 按钮重置损坏的 TCC 记录后重新勾选。

---

## 常用快捷键

| 快捷键 | 功能 |
|---|---|
| `Option + Space` | 全局呼出 / 隐藏 Gemini 主窗口（支持设置页自定义录制） |
| `Option + Shift + S` | 框选区域截图并自动粘贴至输入框 |
| `Option + Shift + V` | 将剪贴板文字或图片速发至 Gemini |
| `Cmd + F` | 在当前对话内查找文本（`Enter` / `Shift + Enter` / `Esc`） |
| `Cmd + [` / `Cmd + ]` | 后退 / 前进（同时支持触控板双指左右滑） |
| `Cmd + ,` | 打开偏好设置 |
| `Cmd + Shift + U` | 展开 / 收起 Computer Use 操控面板 |
| `Cmd + Shift + Esc` | 全局紧急停止 Computer Use 并释放所有按键与鼠标 |

---

## 项目结构

```text
.
├── assets/                     # 应用图标（Apple 12 块规范 icon.icns）与状态栏模板图标
├── build/
│   └── entitlements.mac.plist  # macOS Hardened Runtime 最小权限声明（6 项）
├── docs/
│   ├── ARCHITECTURE.md         # 系统架构、进程通信与核心工程实践
│   ├── BUILDING.md             # macOS 原生构建与 Linux 交叉签名打包指南
│   └── SECURITY_AUDIT.md       # 安全加固与 Electron Fuses 核验清单
├── scripts/
│   ├── after-pack-sign.js      # afterPack 钩子：Electron Fuses 收紧 + codesign/rcodesign 签名（支持 GEMINI_REQUIRE_STABLE_SIGNING=1）
│   ├── build-universal-mac.js  # 跨平台 Universal (x86_64 + arm64) 打包脚本（macOS 用 lipo / Linux 用 rcodesign macho-universal-create）
│   └── verify-release.js       # 自动化发布包验包脚本（单/双架构切片 / Fuses / 签名 / 12 块图标 / 零证书泄漏）
├── src/
│   ├── main/                   # 主进程、配置加密存储、隔离 preload、Computer Use 与 macOS 自动化
│   └── renderer/               # gemini-ui://app/ 本地扁平外壳、偏好设置窗与 0ms 原生弹层
├── test/                       # 79 项 Node 原生单元测试（零外部测试框架依赖）
├── .github/                    # GitHub Actions CI 工作流与 Issue/PR 模板
├── CHANGELOG.md                # 完整版本更新日志
├── CONTRIBUTING.md             # 贡献指南与开发铁律
├── SECURITY.md                 # 安全策略与漏洞反馈渠道
└── package.json
```

---

## 开发与测试

要求 **Node.js >= 20**（推荐 Node.js 24 LTS）。

```bash
# 1. 安装依赖
npm ci

# 2. 全量语法检查
npm run lint:syntax

# 3. 运行全部 79 项单元测试
npm test

# 4. 本地启动（macOS）
npm start

# 5. 构建 Intel x86_64 或双架构 Universal (x86_64 + arm64) 安装包（产物位于 dist/）
npm run build:mac-x64
npm run build:mac-universal

# 6. 发布构建（强制固定证书签名 + 自动运行 verify-release.js 验收）
npm run build:mac-x64:release
npm run build:mac-universal:release
```

更多关于在 **macOS 原生签名** 或 **Linux 上使用 `rcodesign` + 固定自签名证书交叉打包** 的完整步骤，请参阅 [`docs/BUILDING.md`](./docs/BUILDING.md)。

---

## 相关文档

- [系统架构与工程实践 (`docs/ARCHITECTURE.md`)](./docs/ARCHITECTURE.md)
- [构建与跨平台签名指南 (`docs/BUILDING.md`)](./docs/BUILDING.md)
- [安全硬化核验清单 (`docs/SECURITY_AUDIT.md`)](./docs/SECURITY_AUDIT.md)
- [版本变更记录 (`CHANGELOG.md`)](./CHANGELOG.md)
- [贡献指南 (`CONTRIBUTING.md`)](./CONTRIBUTING.md)
- [安全策略 (`SECURITY.md`)](./SECURITY.md)

---

## 免责声明

本项目为社区开源桌面封装客户端，与 Google LLC 无任何官方关联。所有网页对话内容与账号会话均直接与 Google 官方服务器通信，本项目不收集、不上传任何用户数据；本地配置与归档列表仅保存在本机 `~/Library/Application Support/Gemini Intel/`（权限 `0600`），API Key 通过 macOS 钥匙串加密保护。

## License

[MIT](./LICENSE)
