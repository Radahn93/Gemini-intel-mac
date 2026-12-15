'use strict';

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { flipFuses, FuseVersion, FuseV1Options } = require('@electron/fuses');

const ENTITLEMENTS_PATH = path.join(__dirname, '..', 'build', 'entitlements.mac.plist');

const FUSE_CONFIG = Object.freeze({
  version: FuseVersion.V1,
  resetAdHocDarwinSignature: false,
  [FuseV1Options.RunAsNode]: false,
  [FuseV1Options.EnableCookieEncryption]: true,
  [FuseV1Options.EnableNodeOptionsEnvironmentVariable]: false,
  [FuseV1Options.EnableNodeCliInspectArguments]: false,
  [FuseV1Options.EnableEmbeddedAsarIntegrityValidation]: true,
  [FuseV1Options.OnlyLoadAppFromAsar]: true,
  [FuseV1Options.GrantFileProtocolExtraPrivileges]: false,
});

/** 清理 RCODESIGN_BIN，避免 rcodesign 将其解析为未知配置字段 default.bin */
function rcodesignEnv() {
  const env = { ...process.env };
  delete env.RCODESIGN_BIN;
  return env;
}

function findRcodesign() {
  const candidates = [
    process.env.RCODESIGN_BIN,
    'rcodesign',
  ].filter(Boolean);
  for (const bin of candidates) {
    if (bin === 'rcodesign') {
      try {
        execFileSync('rcodesign', ['--version'], { stdio: 'ignore', env: rcodesignEnv() });
        return 'rcodesign';
      } catch {
        continue;
      }
    }
    if (fs.existsSync(bin)) return bin;
  }
  return null;
}

function resolveSigningCert() {
  const p12Path = process.env.GEMINI_CODESIGN_P12 || '';
  const passPath = process.env.GEMINI_CODESIGN_P12_PASSWORD_FILE || '';
  if (p12Path && passPath && fs.existsSync(p12Path) && fs.existsSync(passPath)) {
    return { p12Path, passPath };
  }
  return null;
}

const HELPER_BUNDLE_SCOPES = [
  'Contents/Frameworks/Gemini Helper.app',
  'Contents/Frameworks/Gemini Helper (Renderer).app',
  'Contents/Frameworks/Gemini Helper (GPU).app',
  'Contents/Frameworks/Gemini Helper (Plugin).app',
];

function buildRcodesignArgs(appPath, { cert = null, entitlementsPath = ENTITLEMENTS_PATH } = {}) {
  const args = ['sign'];
  if (cert && cert.p12Path && cert.passPath) {
    args.push('--p12-file', cert.p12Path, '--p12-password-file', cert.passPath);
  }
  const hasEntitlements = Boolean(entitlementsPath && fs.existsSync(entitlementsPath));
  // 主程序与 4 个 Helper 进程全部开启 Hardened Runtime（挡住 DYLD 注入）并携带必需的 JIT / 内存 / 媒体 / AppleEvents 权限声明
  args.push('--code-signature-flags', 'runtime');
  if (hasEntitlements) {
    args.push('--entitlements-xml-file', entitlementsPath);
  }
  for (const scope of HELPER_BUNDLE_SCOPES) {
    args.push('--code-signature-flags', `${scope}:runtime`);
    if (hasEntitlements) {
      args.push('--entitlements-xml-file', `${scope}:${entitlementsPath}`);
    }
  }
  args.push(appPath);
  return args;
}

function isStableSigningRequired() {
  const v = String(process.env.GEMINI_REQUIRE_STABLE_SIGNING || '').trim().toLowerCase();
  return v === '1' || v === 'true' || v === 'yes';
}

function shouldSkipAfterPack(context) {
  const skipEnv = String(process.env.GEMINI_SKIP_AFTER_PACK || '').trim().toLowerCase();
  if (skipEnv === '1' || skipEnv === 'true' || skipEnv === 'yes') {
    return true;
  }
  const outDir = String((context && context.appOutDir) || '');
  // electron-builder universal 构建会先产出 -x64-temp / -arm64-temp 中间目录，跳过它们，等合并后的 Universal 包再统一处理熔丝与签名
  return /-(?:x64|arm64)-temp$/.test(outDir);
}

/**
 * electron-builder afterPack 钩子：
 * 1. 先使用 @electron/fuses 收紧二进制安全开关（禁用 RunAsNode/NODE_OPTIONS/--inspect/file://特权，
 *    开启 Cookie 加密、ASAR 完整性校验与仅从 ASAR 加载）；
 * 2. 再用固定证书 + Hardened Runtime + 完整 Entitlements 递归签名全部嵌套 bundle 与主程序，
 *    使 Designated Requirement 跨版本保持不变，更新后保留 macOS 辅助功能 / 屏幕录制权限；
 * 3. N4：当设置 GEMINI_REQUIRE_STABLE_SIGNING=1 时，若缺少固定证书（P12 或 CSC_NAME）直接中断构建，绝不静默回退为 ad-hoc；
 *    macOS 本机若同时配置了 rcodesign + P12 证书，也优先用 rcodesign 签出与 Linux 流水线完全一致的 Designated Requirement。
 */
async function afterPack(context) {
  if (!context || context.electronPlatformName !== 'darwin') return;
  if (shouldSkipAfterPack(context)) {
    console.log(`[afterPack] 跳过中间构建包（将由最终包统一写入熔丝并签名）：${context.appOutDir}`);
    return;
  }
  const appName = context.packager.appInfo.productFilename;
  const appPath = path.join(context.appOutDir, `${appName}.app`);
  if (!fs.existsSync(appPath)) {
    throw new Error(`afterPack: 未找到目标应用包 ${appPath}`);
  }

  console.log(`[afterPack] 正在收紧 Electron Fuses：${appPath}`);
  const fuseSlices = await flipFuses(appPath, { ...FUSE_CONFIG });
  console.log(`[afterPack] Electron Fuses 已写入（${fuseSlices} 个架构切片）`);

  const requireStable = isStableSigningRequired();
  const rcodesign = findRcodesign();
  const cert = resolveSigningCert();

  // macOS 与 Linux 若均具备 rcodesign + 固定 P12 证书，统一走 rcodesign 产出完全一致的 Designated Requirement
  if (rcodesign && cert) {
    const signArgs = buildRcodesignArgs(appPath, { cert, entitlementsPath: ENTITLEMENTS_PATH });
    console.log(`[afterPack] 使用固定自签名证书 (${cert.p12Path}) + Hardened Runtime 签名 ${appPath}…`);
    execFileSync(rcodesign, signArgs, { stdio: 'inherit', env: rcodesignEnv() });
    return;
  }

  if (process.platform === 'darwin') {
    const identity = String(process.env.CSC_NAME || '').trim();
    if (!identity && requireStable) {
      throw new Error('afterPack: 已启用 GEMINI_REQUIRE_STABLE_SIGNING=1，但未提供固定 P12 证书或 CSC_NAME，已拒绝静默回退 ad-hoc 签名');
    }
    const signId = identity || '-';
    if (signId === '-') {
      console.warn('[afterPack] 未检测到固定证书或 CSC_NAME，仅用于本地开发回退 Hardened Runtime ad-hoc 签名');
    }
    const baseFlags = ['--force', '--options', 'runtime', '--sign', signId];
    if (fs.existsSync(ENTITLEMENTS_PATH)) {
      baseFlags.push('--entitlements', ENTITLEMENTS_PATH);
    }
    for (const scope of HELPER_BUNDLE_SCOPES) {
      const helperPath = path.join(appPath, scope);
      if (fs.existsSync(helperPath)) {
        execFileSync('/usr/bin/codesign', [...baseFlags, '--deep', helperPath], { stdio: 'inherit' });
      }
    }
    console.log(`[afterPack] 使用系统 codesign (${signId}) 签名 ${appPath}`);
    execFileSync('/usr/bin/codesign', [...baseFlags, '--deep', appPath], { stdio: 'inherit' });
    return;
  }

  if (!rcodesign) {
    throw new Error('afterPack: 未找到 rcodesign，无法在 Linux 上为 macOS 应用写入有效签名（可设置 RCODESIGN_BIN）');
  }
  if (requireStable) {
    throw new Error('afterPack: 已启用 GEMINI_REQUIRE_STABLE_SIGNING=1，但未找到固定 P12 证书（GEMINI_CODESIGN_P12 / GEMINI_CODESIGN_P12_PASSWORD_FILE），已拒绝回退 ad-hoc 签名');
  }
  console.warn('[afterPack] 未检测到固定自签名证书，仅用于开发构建回退 Hardened Runtime ad-hoc 签名');
  const signArgs = buildRcodesignArgs(appPath, { cert: null, entitlementsPath: ENTITLEMENTS_PATH });
  execFileSync(rcodesign, signArgs, { stdio: 'inherit', env: rcodesignEnv() });
}

exports.default = afterPack;
exports.FUSE_CONFIG = FUSE_CONFIG;
exports.ENTITLEMENTS_PATH = ENTITLEMENTS_PATH;
exports.buildRcodesignArgs = buildRcodesignArgs;
exports.resolveSigningCert = resolveSigningCert;
exports.isStableSigningRequired = isStableSigningRequired;
exports.shouldSkipAfterPack = shouldSkipAfterPack;
exports.findRcodesign = findRcodesign;
exports.rcodesignEnv = rcodesignEnv;
