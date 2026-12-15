# Contributing to Gemini Desktop for Intel Mac

感谢你的关注与贡献！在提交代码或 Pull Request 前，请先阅读以下开发规范与质量门禁。

## 开发环境准备

- **Node.js**：>= 20（推荐 Node.js 24 LTS）
- **安装依赖**：`npm ci`
- **语法检查**：`npm run lint:syntax`
- **单元测试**：`npm test`（当前共 79 项 Node 原生测试，零外部测试框架依赖）

## 核心工程铁律（必须遵守）

1. **禁止在 `src/main/gemini-preload.js` 中使用 `innerHTML` / `outerHTML` / `insertAdjacentHTML`**
   - `gemini.google.com` 启用了严格的 Trusted Types CSP（`require-trusted-types-for 'script'`），上述调用会直接抛出 `TypeError`。
   - 所有注入节点和 SVG 图标必须使用 `document.createElement` / `document.createElementNS` 构建（已由单元测试强制校验）。
2. **禁止放宽安全边界**
   - 保持 `contextIsolation: true`、`nodeIntegration: false`、`sandbox: true`。
   - 本地 UI 仅通过 `gemini-ui://app/` 加载，`ipcMain.handle` 必须校验调用方来源；`gemini:*` IPC 必须校验 `event.sender === geminiView.webContents`。
   - 禁止向 `win.setVisibleOnAllWorkspaces` 传入 `{ visibleOnFullScreen: true }`（会导致 macOS 隐藏 Dock 图标）。
   - 禁止覆盖默认会话的 `User-Agent`（会触发 Google 登录风控）。
3. **图标规范门禁**
   - 修改 `assets/icon.icns` 时必须保留 Apple `iconutil` 12 块规范结构（`s8mk`, `is32`, `l8mk`, `il32`, `ic07`–`ic14`），严禁在 `icp4`/`icp5`/`icp6` 中写入 PNG 字节流。
4. **隐私与凭据安全**
   - 严禁提交 `.p12`、`.pass`、`.env`、个人邮箱、真实 API Key 或个人对话记录。
   - 测试用例请统一使用 `alice@example.com`、占位密钥等脱敏数据。

## 提交规范

推荐使用 Conventional Commits 风格：

- `feat:` 新增功能
- `fix:` 修复缺陷
- `perf:` 性能优化
- `security:` 安全加固
- `docs:` 文档更新
- `test:` 测试补充
- `refactor:` 重构（无行为变更）

## Pull Request 流程

1. Fork 本仓库并从 `main` 创建特性分支（如 `fix/search-badge-layout`）。
2. 完成修改后补充或更新对应的单元测试（`test/*.test.js`）。
3. 确保本地执行 `npm run lint:syntax && npm test` 全部通过。
4. 提交 PR 并按模板说明改动动机、方案与验证结果。
