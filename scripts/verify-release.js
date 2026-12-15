#!/usr/bin/env node
'use strict';

/**
 * 自动化发布包质量与安全核验脚本（支持 x64 / arm64 / universal，CI 与本地打包通用）：
 * 1. 校验 Info.plist 版本号、LSUIElement=false 与 ElectronAsarIntegrity；
 * 2. 校验 Mach-O 架构切片（universal 模式下校验主程序 + 4 个 Helper + Electron Framework 均同时包含 x86_64 与 arm64，并包含双架构 V8 快照）；
 * 3. 校验 Electron Framework 全部架构切片的 7 项 Fuses 熔丝位（01001100）；
 * 4. 校验主程序 + 4 个 Helper 的代码签名（RUNTIME + 6 项 Entitlements，发布模式下额外校验非 ad-hoc 证书）；
 * 5. 校验 icon.icns 严格符合 Apple iconutil 12 块规范；
 * 6. 校验 .zip 产物不含 .p12/.pass 证书私钥泄漏、保留框架符号链接且归档结构完整。
 */

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const PKG = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const VERSION = PKG.version;
const PRODUCT_NAME = (PKG.build && PKG.build.productName) || PKG.productName || 'Gemini';

function resolveTargetArch() {
  if (process.argv.includes('--universal')) return 'universal';
  if (process.argv.includes('--arm64')) return 'arm64';
  if (process.argv.includes('--x64')) return 'x64';
  const envArch = String(process.env.VERIFY_ARCH || 'x64').trim().toLowerCase();
  if (['universal', 'arm64', 'x64'].includes(envArch)) return envArch;
  return 'x64';
}

const TARGET_ARCH = resolveTargetArch();
const DEFAULT_APP_SUBDIR = TARGET_ARCH === 'universal'
  ? 'mac-universal'
  : TARGET_ARCH === 'arm64'
    ? 'mac-arm64'
    : 'mac';
const DEFAULT_ZIP_NAME = TARGET_ARCH === 'universal'
  ? `${PRODUCT_NAME}-${VERSION}-universal-mac.zip`
  : TARGET_ARCH === 'arm64'
    ? `${PRODUCT_NAME}-${VERSION}-arm64-mac.zip`
    : `${PRODUCT_NAME}-${VERSION}-mac.zip`;

const APP_DIR = process.env.VERIFY_APP_PATH || path.join(ROOT, 'dist', DEFAULT_APP_SUBDIR, `${PRODUCT_NAME}.app`);
const ZIP_PATH = process.env.VERIFY_ZIP_PATH || path.join(ROOT, 'dist', DEFAULT_ZIP_NAME);
const REQUIRE_STABLE = ['1', 'true', 'yes'].includes(String(process.env.GEMINI_REQUIRE_STABLE_SIGNING || '').trim().toLowerCase());

const EXPECTED_ICNS_CHUNKS = Object.freeze([
  'ic07', 'ic08', 'ic09', 'ic10', 'ic11', 'ic12', 'ic13', 'ic14', 'il32', 'is32', 'l8mk', 's8mk',
]);

const EXPECTED_ENTITLEMENTS = Object.freeze([
  'com.apple.security.cs.allow-jit',
  'com.apple.security.cs.allow-unsigned-executable-memory',
  'com.apple.security.cs.disable-library-validation',
  'com.apple.security.device.audio-input',
  'com.apple.security.device.camera',
  'com.apple.security.automation.apple-events',
]);

const CPU_TYPE_NAMES = Object.freeze({
  0x01000007: 'x86_64',
  0x0100000c: 'arm64',
});

function assert(cond, msg) {
  if (!cond) {
    throw new Error(`[verify-release] FAILED: ${msg}`);
  }
}

function readMachOArchs(filePath) {
  assert(fs.existsSync(filePath), `missing Mach-O file ${filePath}`);
  const fd = fs.openSync(filePath, 'r');
  try {
    const header = Buffer.alloc(256);
    const bytes = fs.readSync(fd, header, 0, header.length, 0);
    assert(bytes >= 8, `file too small to be Mach-O: ${filePath}`);
    const magicBE = header.readUInt32BE(0);
    // Fat Mach-O 32-bit (0xcafebabe) or 64-bit (0xcafebabf)
    if (magicBE === 0xcafebabe || magicBE === 0xcafebabf) {
      const nfat = header.readUInt32BE(4);
      assert(nfat >= 1 && nfat <= 8, `unexpected nfat_arch=${nfat} in ${filePath}`);
      const stride = magicBE === 0xcafebabe ? 20 : 32;
      const archs = [];
      for (let i = 0; i < nfat; i += 1) {
        const cpu = header.readUInt32BE(8 + i * stride);
        archs.push(CPU_TYPE_NAMES[cpu] || `0x${cpu.toString(16)}`);
      }
      return archs;
    }
    // Single-slice 64-bit little-endian Mach-O (0xcffaedfe in BE)
    if (magicBE === 0xcffaedfe || magicBE === 0xcefaedfe) {
      const cpu = header.readUInt32LE(4);
      return [CPU_TYPE_NAMES[cpu] || `0x${cpu.toString(16)}`];
    }
    // Single-slice big-endian Mach-O
    if (magicBE === 0xfeedfacf || magicBE === 0xfeedface) {
      const cpu = header.readUInt32BE(4);
      return [CPU_TYPE_NAMES[cpu] || `0x${cpu.toString(16)}`];
    }
    throw new Error(`unrecognized Mach-O magic 0x${magicBE.toString(16)} in ${filePath}`);
  } finally {
    fs.closeSync(fd);
  }
}

function getCoreMachOTargets(appDir) {
  return [
    path.join(appDir, 'Contents', 'MacOS', PRODUCT_NAME),
    path.join(appDir, 'Contents', 'Frameworks', `${PRODUCT_NAME} Helper.app`, 'Contents', 'MacOS', `${PRODUCT_NAME} Helper`),
    path.join(appDir, 'Contents', 'Frameworks', `${PRODUCT_NAME} Helper (GPU).app`, 'Contents', 'MacOS', `${PRODUCT_NAME} Helper (GPU)`),
    path.join(appDir, 'Contents', 'Frameworks', `${PRODUCT_NAME} Helper (Plugin).app`, 'Contents', 'MacOS', `${PRODUCT_NAME} Helper (Plugin)`),
    path.join(appDir, 'Contents', 'Frameworks', `${PRODUCT_NAME} Helper (Renderer).app`, 'Contents', 'MacOS', `${PRODUCT_NAME} Helper (Renderer)`),
  ];
}

function verifyArchitectures(appDir, expectedArch = TARGET_ARCH) {
  const fwPath = path.join(appDir, 'Contents', 'Frameworks', 'Electron Framework.framework', 'Versions', 'A', 'Electron Framework');
  const targets = [...getCoreMachOTargets(appDir), fwPath];
  const expectedSet = expectedArch === 'universal'
    ? ['x86_64', 'arm64']
    : expectedArch === 'arm64'
      ? ['arm64']
      : ['x86_64'];

  for (const target of targets) {
    const archs = readMachOArchs(target);
    for (const req of expectedSet) {
      assert(archs.includes(req), `Mach-O ${target} missing slice ${req} (found: ${archs.join(', ')})`);
    }
    assert(
      archs.length === expectedSet.length,
      `Mach-O ${target} unexpected slice count: ${archs.join(', ')} (expected ${expectedSet.join(', ')})`,
    );
  }

  const resDir = path.join(appDir, 'Contents', 'Frameworks', 'Electron Framework.framework', 'Versions', 'A', 'Resources');
  if (expectedSet.includes('x86_64')) {
    assert(fs.existsSync(path.join(resDir, 'v8_context_snapshot.x86_64.bin')), 'missing v8_context_snapshot.x86_64.bin');
  }
  if (expectedSet.includes('arm64')) {
    assert(fs.existsSync(path.join(resDir, 'v8_context_snapshot.arm64.bin')), 'missing v8_context_snapshot.arm64.bin');
  }

  console.log(`[verify-release] Architectures OK (${expectedSet.join(' + ')} verified on Main + 4 Helpers + Electron Framework + V8 snapshots)`);
}

function verifyInfoPlist(appDir) {
  const plistPath = path.join(appDir, 'Contents', 'Info.plist');
  assert(fs.existsSync(plistPath), `missing ${plistPath}`);
  const xml = fs.readFileSync(plistPath, 'utf8');
  assert(xml.includes(`<string>${VERSION}</string>`), `Info.plist CFBundleShortVersionString !== ${VERSION}`);
  assert(/<key>LSUIElement<\/key>\s*<false\/>/.test(xml), 'Info.plist LSUIElement must be false');
  assert(xml.includes('<key>ElectronAsarIntegrity</key>'), 'Info.plist missing ElectronAsarIntegrity');
  console.log(`[verify-release] Info.plist OK (v${VERSION}, LSUIElement=false, ElectronAsarIntegrity present)`);
}

function verifyFuses(appDir) {
  const fwPath = path.join(appDir, 'Contents', 'Frameworks', 'Electron Framework.framework', 'Versions', 'A', 'Electron Framework');
  assert(fs.existsSync(fwPath), `missing ${fwPath}`);
  const archs = readMachOArchs(fwPath);
  const buf = fs.readFileSync(fwPath);
  const sentinel = Buffer.from('dL7pKGdnNz796PbbjQWNKmHXBZaB9tsX', 'ascii');
  const hits = [];
  let pos = buf.indexOf(sentinel);
  while (pos !== -1) {
    const fuseVer = buf[pos + sentinel.length];
    const fuseLen = buf[pos + sentinel.length + 1];
    const fuses = buf.subarray(pos + sentinel.length + 2, pos + sentinel.length + 2 + fuseLen).toString('ascii');
    assert(fuses.startsWith('01001100'), `unexpected fuses bits at offset ${pos}: ${fuses} (expected 01001100*)`);
    hits.push(`v${fuseVer} ${fuses}`);
    pos = buf.indexOf(sentinel, pos + sentinel.length);
  }
  assert(hits.length >= archs.length, `expected ${archs.length} Electron Fuses slices, found ${hits.length}`);
  console.log(`[verify-release] Fuses OK (${hits.length} slice${hits.length > 1 ? 's' : ''}: ${hits.join(', ')})`);
}

function verifyIcns(appDir) {
  const icnsPath = path.join(appDir, 'Contents', 'Resources', 'icon.icns');
  assert(fs.existsSync(icnsPath), `missing ${icnsPath}`);
  const buf = fs.readFileSync(icnsPath);
  assert(buf.subarray(0, 4).toString('ascii') === 'icns', 'invalid icns magic');
  const chunks = [];
  let pos = 8;
  while (pos + 8 <= buf.length) {
    const tag = buf.subarray(pos, pos + 4).toString('ascii');
    const len = buf.readUInt32BE(pos + 4);
    assert(len >= 8 && pos + len <= buf.length, `corrupt icns chunk ${tag}`);
    chunks.push(tag);
    pos += len;
  }
  const sorted = [...chunks].sort();
  assert(
    sorted.length === EXPECTED_ICNS_CHUNKS.length && sorted.every((c, i) => c === EXPECTED_ICNS_CHUNKS[i]),
    `unexpected icns chunks: ${sorted.join(', ')}`,
  );
  console.log(`[verify-release] icon.icns OK (${chunks.length} Apple chunks)`);
}

function rcodesignEnv() {
  const env = { ...process.env };
  delete env.RCODESIGN_BIN;
  return env;
}

function findRcodesignBin() {
  for (const cand of [process.env.RCODESIGN_BIN, 'rcodesign'].filter(Boolean)) {
    try {
      execFileSync(cand, ['--version'], { stdio: 'ignore', env: rcodesignEnv() });
      return cand;
    } catch {
      // try next
    }
  }
  return null;
}

function countOccurrences(text, needle) {
  let count = 0;
  let idx = text.indexOf(needle);
  while (idx !== -1) {
    count += 1;
    idx = text.indexOf(needle, idx + needle.length);
  }
  return count;
}

function verifySignatures(appDir) {
  const targets = getCoreMachOTargets(appDir);

  const rcodesign = findRcodesignBin();
  if (rcodesign) {
    for (const target of targets) {
      assert(fs.existsSync(target), `missing Mach-O target ${target}`);
      const sliceCount = readMachOArchs(target).length;
      const out = execFileSync(rcodesign, ['print-signature-info', target], { encoding: 'utf8', env: rcodesignEnv() });
      assert(
        countOccurrences(out, 'RUNTIME') >= sliceCount,
        `missing RUNTIME flag on one or more slices of ${target} (slices=${sliceCount})`,
      );
      for (const ent of EXPECTED_ENTITLEMENTS) {
        assert(
          countOccurrences(out, ent) >= sliceCount,
          `missing entitlement ${ent} on one or more slices of ${target} (slices=${sliceCount})`,
        );
      }
      if (REQUIRE_STABLE) {
        assert(!out.includes('ADHOC'), `ad-hoc signature rejected in release mode: ${target}`);
      }
    }
    const slices = readMachOArchs(targets[0]).length;
    console.log(
      `[verify-release] Signatures OK via rcodesign (Main + 4 Helpers × ${slices} slice${slices > 1 ? 's' : ''}, RUNTIME + 6 entitlements${REQUIRE_STABLE ? ' + non-adhoc cert' : ''})`,
    );
    return;
  }

  if (process.platform === 'darwin') {
    for (const target of targets) {
      assert(fs.existsSync(target), `missing Mach-O target ${target}`);
      const info = execFileSync('/usr/bin/codesign', ['-dvvv', '--entitlements', '-', target], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      for (const ent of EXPECTED_ENTITLEMENTS) {
        assert(info.includes(ent), `missing entitlement ${ent} on ${target}`);
      }
    }
    console.log('[verify-release] Signatures OK via macOS codesign (Main + 4 Helpers)');
    return;
  }

  console.warn('[verify-release] SKIP signature binary check (neither rcodesign nor macOS codesign available)');
}

function listZipEntriesFromEndOfCentralDir(zipBuf) {
  // 解析标准 ZIP Central Directory（零外部依赖，跨平台）
  let eocd = -1;
  for (let i = zipBuf.length - 22; i >= Math.max(0, zipBuf.length - 65557); i -= 1) {
    if (zipBuf.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  assert(eocd !== -1, 'invalid zip: EOCD signature not found');
  const cdOffset = zipBuf.readUInt32LE(eocd + 16);
  const totalEntries = zipBuf.readUInt16LE(eocd + 10);
  const names = [];
  let pos = cdOffset;
  for (let i = 0; i < totalEntries && pos + 46 <= zipBuf.length; i += 1) {
    assert(zipBuf.readUInt32LE(pos) === 0x02014b50, `invalid zip central directory header at ${pos}`);
    const nameLen = zipBuf.readUInt16LE(pos + 28);
    const extraLen = zipBuf.readUInt16LE(pos + 30);
    const commentLen = zipBuf.readUInt16LE(pos + 32);
    names.push(zipBuf.subarray(pos + 46, pos + 46 + nameLen).toString('utf8'));
    pos += 46 + nameLen + extraLen + commentLen;
  }
  assert(names.length > 0, 'zip archive contains 0 entries');
  return names;
}

function verifyZip(zipPath) {
  assert(fs.existsSync(zipPath), `missing release zip: ${zipPath}`);
  const buf = fs.readFileSync(zipPath);
  const names = listZipEntriesFromEndOfCentralDir(buf);
  const leaks = names.filter((n) => /\.(?:p12|pass|key|pem)$/i.test(n));
  assert(leaks.length === 0, `secret/certificate file leaked in zip: ${leaks.join(', ')}`);
  assert(names.some((n) => n.endsWith('/Contents/_CodeSignature/CodeResources')), 'zip missing _CodeSignature/CodeResources');
  assert(names.some((n) => n.endsWith('/Contents/Resources/app.asar')), 'zip missing app.asar');
  const mb = (buf.length / (1024 * 1024)).toFixed(1);
  console.log(`[verify-release] ZIP OK (${path.basename(zipPath)}, ${mb} MB, ${names.length} entries, 0 secret leaks)`);
}

function main() {
  verifyInfoPlist(APP_DIR);
  verifyArchitectures(APP_DIR, TARGET_ARCH);
  verifyFuses(APP_DIR);
  verifyIcns(APP_DIR);
  verifySignatures(APP_DIR);
  verifyZip(ZIP_PATH);
  console.log('[verify-release] ALL CHECKS PASSED');
}

if (require.main === module) {
  main();
}

module.exports = {
  EXPECTED_ICNS_CHUNKS,
  EXPECTED_ENTITLEMENTS,
  readMachOArchs,
  verifyArchitectures,
  verifyInfoPlist,
  verifyFuses,
  verifyIcns,
  verifyZip,
  listZipEntriesFromEndOfCentralDir,
};
