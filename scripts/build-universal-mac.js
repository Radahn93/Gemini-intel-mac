#!/usr/bin/env node
'use strict';

/**
 * 跨平台 macOS Universal (x86_64 + arm64) 打包脚本（兼容 Linux 与 macOS）：
 * 1. 使用 electron-builder 分别构建未签名的 x64 与 arm64 临时 .app（放入 dist/.universal-tmp，不污染 dist/mac）；
 * 2. 将所有单架构 Mach-O 合并为 Fat Mach-O（macOS 用 /usr/bin/lipo，Linux 用 rcodesign macho-universal-create），
 *    保留全部架构专属快照（v8_context_snapshot.x86_64.bin + v8_context_snapshot.arm64.bin）并校验其余文件 SHA-256 一致；
 * 3. 调用 after-pack-sign.js 一次性对双架构切片写入 Electron Fuses 并完成固定证书 + Hardened Runtime + 6 项 Entitlements 递归签名；
 * 4. 保留全部符号链接与 POSIX 权限打包输出 dist/Gemini-<version>-universal-mac.zip，并清理临时目录。
 */

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const afterPackMod = require('./after-pack-sign');

const ROOT = path.join(__dirname, '..');
const PKG = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const VERSION = PKG.version;
const PRODUCT_NAME = (PKG.build && PKG.build.productName) || PKG.productName || 'Gemini';
const APP_FILENAME = `${PRODUCT_NAME}.app`;
const DIST_DIR = path.join(ROOT, 'dist');
const TMP_ROOT = path.join(DIST_DIR, '.universal-tmp');
const UNIVERSAL_OUT_DIR = path.join(DIST_DIR, 'mac-universal');
const UNIVERSAL_APP_PATH = path.join(UNIVERSAL_OUT_DIR, APP_FILENAME);
const UNIVERSAL_ZIP_PATH = path.join(DIST_DIR, `${PRODUCT_NAME}-${VERSION}-universal-mac.zip`);

const SINGLE_MACHO_MAGICS = new Set([0xfeedface, 0xcefaedfe, 0xfeedfacf, 0xcffaedfe]);
const FAT_MACHO_MAGICS = new Set([0xcafebabe, 0xbebafeca, 0xcafebabf, 0xbfbafeca]);

function readMagicBE(filePath) {
  const fd = fs.openSync(filePath, 'r');
  try {
    const buf = Buffer.alloc(4);
    const bytes = fs.readSync(fd, buf, 0, 4, 0);
    if (bytes < 4) return 0;
    return buf.readUInt32BE(0);
  } finally {
    fs.closeSync(fd);
  }
}

function classifyMachO(filePath) {
  const magic = readMagicBE(filePath);
  if (FAT_MACHO_MAGICS.has(magic)) return 'fat';
  if (SINGLE_MACHO_MAGICS.has(magic)) return 'single';
  return 'none';
}

function sha256File(filePath) {
  const hash = crypto.createHash('sha256');
  hash.update(fs.readFileSync(filePath));
  return hash.digest('hex');
}

function walkRegularFiles(baseDir) {
  const results = [];
  function walk(dir) {
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    for (const ent of entries) {
      const full = path.join(dir, ent.name);
      const rel = path.relative(baseDir, full);
      if (rel === 'Contents/_CodeSignature' || rel.includes('/_CodeSignature/')) continue;
      if (ent.isSymbolicLink()) continue;
      if (ent.isDirectory()) {
        walk(full);
      } else if (ent.isFile()) {
        results.push(rel);
      }
    }
  }
  walk(baseDir);
  return results.sort();
}

function isArchSpecificSnapshot(relPath) {
  return /\.(?:x86_64|arm64)\.bin$/i.test(relPath);
}

function resolveElectronBuilderBin() {
  const bin = path.join(ROOT, 'node_modules', '.bin', 'electron-builder');
  if (fs.existsSync(bin)) return bin;
  return 'electron-builder';
}

function resolve7zaBin() {
  try {
    const sevenZip = require('7zip-bin');
    if (sevenZip && sevenZip.path7za && fs.existsSync(sevenZip.path7za)) {
      return sevenZip.path7za;
    }
  } catch {
    // fallback below
  }
  return null;
}

function runSingleArchDirBuild(arch, tmpOutDir) {
  const eb = resolveElectronBuilderBin();
  const env = {
    ...process.env,
    GEMINI_SKIP_AFTER_PACK: '1',
  };
  console.log(`[universal] 构建 ${arch} 临时应用包 -> ${tmpOutDir}`);
  execFileSync(
    eb,
    ['--mac', 'dir', `--${arch}`, `-c.directories.output=${tmpOutDir}`],
    { cwd: ROOT, stdio: 'inherit', env },
  );
  const expectedDir = arch === 'x64' ? path.join(tmpOutDir, 'mac') : path.join(tmpOutDir, `mac-${arch}`);
  const appPath = path.join(expectedDir, APP_FILENAME);
  if (!fs.existsSync(appPath)) {
    throw new Error(`未找到 ${arch} 临时构建产物：${appPath}`);
  }
  return appPath;
}

function mergeMachOFile(x64File, arm64File, outFile, rcodesignBin) {
  const stat = fs.statSync(x64File);
  const tmpFile = `${outFile}.universal-tmp-${process.pid}`;
  try {
    if (process.platform === 'darwin') {
      execFileSync('/usr/bin/lipo', [x64File, arm64File, '-create', '-output', tmpFile], { stdio: 'inherit' });
    } else {
      if (!rcodesignBin) {
        throw new Error('在 Linux 上合并 Universal Mach-O 需要 rcodesign（可设置 RCODESIGN_BIN）');
      }
      execFileSync(
        rcodesignBin,
        ['macho-universal-create', '--output', tmpFile, x64File, arm64File],
        { stdio: 'inherit', env: afterPackMod.rcodesignEnv() },
      );
    }
    fs.chmodSync(tmpFile, stat.mode & 0o7777);
    fs.renameSync(tmpFile, outFile);
  } catch (err) {
    fs.rmSync(tmpFile, { force: true });
    throw err;
  }
}

function mergeUniversalApp(x64AppPath, arm64AppPath, outAppPath) {
  fs.rmSync(outAppPath, { recursive: true, force: true });
  fs.mkdirSync(path.dirname(outAppPath), { recursive: true });
  // cp -a 保留全部 .framework 符号链接与文件权限
  execFileSync('cp', ['-a', x64AppPath, outAppPath], { stdio: 'inherit' });

  const x64Files = new Set(walkRegularFiles(x64AppPath));
  const arm64Files = new Set(walkRegularFiles(arm64AppPath));

  const uniqueX64 = [...x64Files].filter((f) => !arm64Files.has(f) && !isArchSpecificSnapshot(f));
  const uniqueArm64 = [...arm64Files].filter((f) => !x64Files.has(f) && !isArchSpecificSnapshot(f));
  if (uniqueX64.length > 0 || uniqueArm64.length > 0) {
    throw new Error(
      `x64 与 arm64 文件集合不一致：仅 x64=${JSON.stringify(uniqueX64)}，仅 arm64=${JSON.stringify(uniqueArm64)}`,
    );
  }

  // 复制 arm64 专属 V8 快照等文件（例如 v8_context_snapshot.arm64.bin）
  let copiedSnapshots = 0;
  for (const rel of arm64Files) {
    if (!x64Files.has(rel) && isArchSpecificSnapshot(rel)) {
      const src = path.join(arm64AppPath, rel);
      const dst = path.join(outAppPath, rel);
      fs.mkdirSync(path.dirname(dst), { recursive: true });
      fs.copyFileSync(src, dst);
      fs.chmodSync(dst, fs.statSync(src).mode & 0o7777);
      copiedSnapshots += 1;
      console.log(`[universal] 合并架构快照：${rel}`);
    }
  }

  const rcodesignBin = process.platform === 'darwin' ? null : afterPackMod.findRcodesign();
  let mergedMachO = 0;
  let alreadyFat = 0;
  let verifiedPlain = 0;

  for (const rel of x64Files) {
    if (!arm64Files.has(rel)) continue; // x64 专属快照已随 cp -a 复制
    const x64Full = path.join(x64AppPath, rel);
    const arm64Full = path.join(arm64AppPath, rel);
    const outFull = path.join(outAppPath, rel);

    const x64Kind = classifyMachO(x64Full);
    const arm64Kind = classifyMachO(arm64Full);

    if (x64Kind === 'fat' && arm64Kind === 'fat') {
      alreadyFat += 1;
      continue;
    }

    if (x64Kind === 'single' && arm64Kind === 'single') {
      mergeMachOFile(x64Full, arm64Full, outFull, rcodesignBin);
      mergedMachO += 1;
      continue;
    }

    if (x64Kind !== arm64Kind) {
      throw new Error(`文件类型在双架构间不匹配：${rel} (x64=${x64Kind}, arm64=${arm64Kind})`);
    }

    // 非 Mach-O 普通文件（含 app.asar 与 Info.plist）：校验 SHA-256 完全一致
    if (path.basename(path.dirname(rel)) === 'MainMenu.nib') {
      verifiedPlain += 1;
      continue;
    }
    const h1 = sha256File(x64Full);
    const h2 = sha256File(arm64Full);
    if (h1 !== h2) {
      throw new Error(`非二进制文件内容在 x64/arm64 间不一致：${rel} (${h1.slice(0, 12)} !== ${h2.slice(0, 12)})`);
    }
    verifiedPlain += 1;
  }

  console.log(
    `[universal] 合并完成：${mergedMachO} 个 Mach-O 已合成双架构，${alreadyFat} 个已是 Fat，${copiedSnapshots} 个 arm64 快照已补充，${verifiedPlain} 个普通文件校验一致`,
  );
}

function createUniversalZip(appDir, zipPath) {
  fs.rmSync(zipPath, { force: true });
  const parentDir = path.dirname(appDir);
  const appBase = path.basename(appDir);

  if (process.platform === 'darwin') {
    console.log(`[universal] 使用 ditto 打包 ${zipPath}…`);
    execFileSync('/usr/bin/ditto', ['-c', '-k', '--sequesterRsrc', '--keepParent', appBase, zipPath], {
      cwd: parentDir,
      stdio: 'inherit',
    });
    return;
  }

  const bin7za = resolve7zaBin();
  if (bin7za) {
    console.log(`[universal] 使用 7za (-snl 保留符号链接) 打包 ${zipPath}…`);
    execFileSync(bin7za, ['a', '-tzip', '-mx=7', '-mtc=off', '-snl', zipPath, appBase], {
      cwd: parentDir,
      stdio: 'inherit',
    });
    return;
  }

  console.log(`[universal] 使用 zip (-y 保留符号链接) 打包 ${zipPath}…`);
  execFileSync('zip', ['-q', '-r', '-y', '-7', zipPath, appBase], {
    cwd: parentDir,
    stdio: 'inherit',
  });
}

async function main() {
  fs.rmSync(TMP_ROOT, { recursive: true, force: true });
  fs.mkdirSync(TMP_ROOT, { recursive: true });

  try {
    const x64TmpDir = path.join(TMP_ROOT, 'x64');
    const arm64TmpDir = path.join(TMP_ROOT, 'arm64');
    const x64App = runSingleArchDirBuild('x64', x64TmpDir);
    const arm64App = runSingleArchDirBuild('arm64', arm64TmpDir);

    mergeUniversalApp(x64App, arm64App, UNIVERSAL_APP_PATH);

    // 统一在最终 Universal 包上写入双切片 Fuses 并递归签名
    const prevSkip = process.env.GEMINI_SKIP_AFTER_PACK;
    delete process.env.GEMINI_SKIP_AFTER_PACK;
    try {
      await afterPackMod.default({
        electronPlatformName: 'darwin',
        appOutDir: UNIVERSAL_OUT_DIR,
        packager: { appInfo: { productFilename: PRODUCT_NAME } },
      });
    } finally {
      if (prevSkip !== undefined) process.env.GEMINI_SKIP_AFTER_PACK = prevSkip;
    }

    createUniversalZip(UNIVERSAL_APP_PATH, UNIVERSAL_ZIP_PATH);
    const mb = (fs.statSync(UNIVERSAL_ZIP_PATH).size / (1024 * 1024)).toFixed(1);
    console.log(`[universal] 完成：${UNIVERSAL_ZIP_PATH} (${mb} MB)`);
  } finally {
    fs.rmSync(TMP_ROOT, { recursive: true, force: true });
  }
}

if (require.main === module) {
  main().catch((err) => {
    console.error(`[universal] FAILED: ${err && err.stack ? err.stack : err}`);
    process.exit(1);
  });
}

module.exports = {
  classifyMachO,
  isArchSpecificSnapshot,
  mergeUniversalApp,
  createUniversalZip,
};
