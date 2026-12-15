# 构建与跨平台签名打包指南

本项目支持在 **macOS** 上原生构建，也支持在 **Linux** 上通过 `electron-builder` + `rcodesign` 交叉打包带 Hardened Runtime 签名的 **Intel (`x86_64`)** 与 **Universal (`x86_64 + arm64`)** 双架构 macOS 应用包。

## 1. 环境要求

- **Node.js**：>= 20（推荐 Node.js 24 LTS）
- **npm**：随 Node.js 附带（建议使用 `npm ci` 保证锁定版本一致）

## 2. 本地测试

```bash
npm ci
npm run lint:syntax
npm test
```

## 3. 在 macOS 上原生构建

```bash
# 仅构建 Intel x86_64
npm run build:mac-x64

# 构建双架构 Universal (x86_64 + arm64，原生支持 Apple Silicon 与 Intel Mac)
npm run build:mac-universal
```

- `scripts/after-pack-sign.js` 会自动执行：
  1. 使用 `@electron/fuses` 收紧全部 7 项 Electron 安全熔丝；
  2. 若配置了 `GEMINI_CODESIGN_P12` 且本机可用 `rcodesign`，优先走与 Linux 完全一致的 `.p12` 签名路径（保持跨平台 Designated Requirement 一致）；否则调用系统 `/usr/bin/codesign` 配合 `build/entitlements.mac.plist` 与 `--options runtime` 递归签名。
- 如本机钥匙串已安装开发者证书或自签名代码签名证书，可通过环境变量指定签名身份：
  ```bash
  CSC_NAME="Developer ID Application: Your Name" npm run build:mac-x64
  ```
  未设置 `CSC_NAME` 且未配置 `.p12` 时，开发构建默认使用 `-`（Hardened Runtime ad-hoc 签名）；正式发布请使用 `npm run build:mac-x64:release`（启用 `GEMINI_REQUIRE_STABLE_SIGNING=1`，缺少稳定证书时立即报错中断，防止无意回落 ad-hoc）。

## 4. 在 Linux 上交叉构建并签名（推荐搭配固定自签名证书）

### 4.1 安装 `rcodesign`
从开源项目 [apple-codesign](https://github.com/indygreg/apple-platform-rs/releases) 下载对应 Linux 架构的 `rcodesign` 二进制，放到 `PATH` 中（或通过 `RCODESIGN_BIN` 指定路径）。

### 4.2 生成个人固定自签名证书（可选但强烈推荐）
使用固定证书签名后，应用跨版本升级时 Designated Requirement 保持恒定，macOS 13+ 的「辅助功能」与「屏幕录制」TCC 授权不会在每次升级后重置：

```bash
mkdir -p ~/.gemini-certs && chmod 700 ~/.gemini-certs
openssl rand -base64 24 > ~/.gemini-certs/codesign.pass
chmod 600 ~/.gemini-certs/codesign.pass

rcodesign generate-self-signed-certificate \
  --person-name "Gemini Intel Local Signing" \
  --country-name US \
  --validity-days 3650 \
  --profile apple-developer-id-application \
  --p12-file ~/.gemini-certs/codesign.p12 \
  --p12-password-file ~/.gemini-certs/codesign.pass

chmod 600 ~/.gemini-certs/codesign.p12
```

> **安全提示**：请务必将 `.p12` 和 `.pass` 保存在代码仓库之外，**绝不要提交到 Git 或打入发布压缩包**。

### 4.3 执行交叉构建

```bash
export RCODESIGN_BIN=/path/to/rcodesign
export GEMINI_CODESIGN_P12="$HOME/.gemini-certs/codesign.p12"
export GEMINI_CODESIGN_P12_PASSWORD_FILE="$HOME/.gemini-certs/codesign.pass"

# 正式发布构建（强校验稳定证书 + 自动执行发布验收）
npm run build:mac-x64:release
npm run build:mac-universal:release

# 仅开发预览构建（允许在缺少证书时回落 ad-hoc）
npm run build:mac-x64
npm run build:mac-universal
```

- `build:mac-x64:release` 与 `build:mac-universal:release` 会自动注入 `GEMINI_REQUIRE_STABLE_SIGNING=1` 并在打包后执行 `verify-release.js`（Universal 模式额外校验 14 个 Fat Mach-O 的 `x86_64 + arm64` 双切片、双架构 V8 快照及双切片 Fuses/签名）。
- 构建完成后产物分别位于 `dist/Gemini-<version>-mac.zip` 与 `dist/Gemini-<version>-universal-mac.zip`。

## 5. 自动化发布前验收（`npm run verify:release`）

项目内置 [`scripts/verify-release.js`](../scripts/verify-release.js)，可一键核验全部发布质量门禁（支持 `--allow-adhoc` 用于无证书的 CI 开发预览包）：

1. `Contents/Info.plist`：`CFBundleShortVersionString` 与 `package.json` 一致、`LSUIElement` 为 `false`、包含 `ElectronAsarIntegrity`。
2. Electron Fuses：`Electron Framework` 熔丝位包含 `01001100`（全部 7 项安全开关收紧）。
3. 签名与权限：主程序与全部 4 个 Helper 进程均含 `CodeSignatureFlags(RUNTIME)` 与 6 项 Entitlements。
4. 图标规范：`Contents/Resources/icon.icns` 包含全部 12 块 Apple 规范块（`s8mk`, `is32`, `l8mk`, `il32`, `ic07`–`ic14`）。
5. 压缩包安全与完整：不含 `.p12` / `.pass` / `.env` 等敏感文件，ZIP 校验无损坏。
