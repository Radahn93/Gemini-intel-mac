'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { sanitizeConfig, ConfigStore, DEFAULT_CONFIG, SUPPORTED_MODELS } = require('../src/main/config');

test('sanitizeConfig: 丢弃未知字段并给出默认值', () => {
  const cfg = sanitizeConfig({ evil: 1, supportedModels: ['x'], model: 'gemini-4-argon' });
  assert.equal(cfg.evil, undefined);
  assert.equal(cfg.supportedModels, undefined);
  assert.equal(cfg.model, 'gemini-4-argon');
  assert.equal(cfg.loginMode, 'native');
  assert.equal(cfg.maxTurns, DEFAULT_CONFIG.maxTurns);
});

test('sanitizeConfig: 校验模型名、登录模式、轮数与窗口尺寸', () => {
  const cfg = sanitizeConfig({
    model: 'bad model; rm -rf',
    loginMode: 'chrome',
    maxTurns: 999,
    proxyMode: 'weird',
    windowBounds: { width: 10, height: 99999 },
    hideDuringAction: undefined,
    toggleShortcut: '   ',
  });
  assert.equal(cfg.model, DEFAULT_CONFIG.model);
  assert.equal(cfg.loginMode, 'native');
  assert.equal(cfg.maxTurns, 50);
  assert.equal(cfg.proxyMode, 'system');
  assert.deepEqual(cfg.windowBounds, { width: 680, height: 2160 });
  assert.equal(cfg.hideDuringAction, true);
  assert.equal(cfg.toggleShortcut, DEFAULT_CONFIG.toggleShortcut);
  assert.equal(sanitizeConfig({ loginMode: 'firefox' }).loginMode, 'firefox');
});

test('模型列表不再包含未确认支持 Computer Use 的 gemini-4-neon', () => {
  assert.ok(!SUPPORTED_MODELS.includes('gemini-4-neon'));
  assert.ok(SUPPORTED_MODELS.includes('gemini-4-hydrogen'));
});

test('ConfigStore: 原子写入、权限 600、deferSave 合并写盘', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gi-cfg-'));
  const store = new ConfigStore(dir);
  store.update({ apiKey: ' key ' });
  const file = path.join(dir, 'gemini-intel-config.json');
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).apiKey, 'key');
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);

  store.update({ windowBounds: { width: 1000 } }, { deferSave: true });
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).windowBounds.width, DEFAULT_CONFIG.windowBounds.width);
  store.flush();
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).windowBounds.width, 1000);

  fs.writeFileSync(file, '{broken');
  assert.equal(new ConfigStore(dir).get().apiKey, '');
});

test('外观配置：主题、侧边栏字号滑块、页面缩放滑块与本地弹窗校验', () => {
  const d = sanitizeConfig({});
  assert.equal(d.theme, 'system');
  assert.equal(d.sidebarFont, 'match');
  assert.equal(d.sidebarFontSize, 14);
  assert.equal(d.pageZoom, 1);
  assert.equal(d.sidebarSelectedBold, false);
  assert.equal(d.antigravityFont, true);
  assert.equal(d.hideDownloadAppPromo, true);
  assert.equal(d.nativeAccountPopover, true);
  assert.equal(d.keepAliveInBackground, false);
  assert.equal(sanitizeConfig({ sidebarSelectedBold: 1 }).sidebarSelectedBold, true);
  assert.equal(sanitizeConfig({ antigravityFont: false }).antigravityFont, false);
  assert.equal(sanitizeConfig({ hideDownloadAppPromo: false }).hideDownloadAppPromo, false);
  assert.equal(sanitizeConfig({ nativeAccountPopover: false }).nativeAccountPopover, false);
  assert.equal(sanitizeConfig({ keepAliveInBackground: 1 }).keepAliveInBackground, true);
  const c = sanitizeConfig({ theme: 'dark', sidebarFont: 'custom', sidebarFontSize: 15.6, pageZoom: 1.234 });
  assert.deepEqual([c.theme, c.sidebarFont, c.sidebarFontSize, c.pageZoom], ['dark', 'custom', 15.5, 1.23]);
  const bad = sanitizeConfig({ theme: 'neon', sidebarFont: 'huge', sidebarFontSize: 99, pageZoom: 'x' });
  assert.deepEqual([bad.theme, bad.sidebarFont, bad.sidebarFontSize, bad.pageZoom], ['system', 'match', 24, 1]);
  assert.equal(sanitizeConfig({ sidebarFontSize: 4 }).sidebarFontSize, 10);
  assert.equal(sanitizeConfig({ pageZoom: 9 }).pageZoom, 2.0);
  assert.equal(sanitizeConfig({ pageZoom: 0.1 }).pageZoom, 0.5);
  assert.equal(d.sidebarWidth, null);
  assert.equal(sanitizeConfig({ sidebarWidth: 340 }).sidebarWidth, 340);
  assert.equal(sanitizeConfig({ sidebarWidth: 50 }).sidebarWidth, 196);
  assert.equal(sanitizeConfig({ sidebarWidth: 999 }).sidebarWidth, 600);
  assert.equal(sanitizeConfig({ sidebarWidth: null }).sidebarWidth, null);
  assert.equal(sanitizeConfig({ sidebarWidth: 'invalid' }).sidebarWidth, null);
  assert.deepEqual(d.archivedConversations, []);
  assert.deepEqual(d.archivedConversationTitleHashes, {});
  assert.equal(d.showArchivedConversations, false);
  const { hashArchiveTitle } = require('../src/main/config');
  const arch = sanitizeConfig({
    archivedConversations: [' id:abc12345 ', 'id:abc12345', '', 123, 'title:天气预报'],
    archivedConversationTitles: {
      'id:abc12345': '  项目架构设计评审  ',
      'id:orphan9999': '已取消归档应自动清理',
      'title:天气预报': '非 id 键应丢弃',
    },
    showArchivedConversations: true,
  });
  assert.deepEqual(arch.archivedConversations, ['id:abc12345', 'title:天气预报']);
  assert.deepEqual(arch.archivedConversationTitleHashes, { 'id:abc12345': hashArchiveTitle('项目架构设计评审') });
  assert.equal(arch.showArchivedConversations, true);

  // 多显示器窗口坐标 x/y 校验与保留
  const wbWithPos = sanitizeConfig({ windowBounds: { x: 2100.4, y: 120.6, width: 1200, height: 800 } });
  assert.deepEqual(wbWithPos.windowBounds, { x: 2100, y: 121, width: 1200, height: 800 });
  const wbNoPos = sanitizeConfig({ windowBounds: { width: 1200, height: 800 } });
  assert.equal('x' in wbNoPos.windowBounds, false);
});

test('API Key safeStorage 加密落盘、重新加载解密与旧明文自动迁移', () => {
  const { createSafeStorageCrypto } = require('../src/main/config');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gi-cfg-sec-'));
  const fakeSafeStorage = {
    isEncryptionAvailable: () => true,
    encryptString: (plain) => Buffer.from(`cipher:${plain}`, 'utf8'),
    decryptString: (buf) => {
      const s = buf.toString('utf8');
      assert.ok(s.startsWith('cipher:'));
      return s.slice(7);
    },
  };
  const crypto = createSafeStorageCrypto(fakeSafeStorage);

  // 1. 新写入时磁盘不含明文 apiKey，而是保存 apiKeyEncrypted
  const store = new ConfigStore(dir, { secretCrypto: crypto });
  store.update({ apiKey: 'AIzaSySecretKey12345' });
  const rawDisk = JSON.parse(fs.readFileSync(store.filePath, 'utf8'));
  assert.equal(rawDisk.apiKey, '');
  assert.ok(rawDisk.apiKeyEncrypted && rawDisk.apiKeyEncrypted.startsWith('enc:'));
  assert.equal(store.get().apiKey, 'AIzaSySecretKey12345');

  // 2. 重启重新加载能自动解密还原
  const store2 = new ConfigStore(dir, { secretCrypto: crypto });
  assert.equal(store2.get().apiKey, 'AIzaSySecretKey12345');

  // 3. 旧版明文文件加载后自动原地迁移为密文
  const dirLegacy = fs.mkdtempSync(path.join(os.tmpdir(), 'gi-cfg-leg-'));
  fs.writeFileSync(path.join(dirLegacy, 'gemini-intel-config.json'), JSON.stringify({ apiKey: 'AIzaLegacyPlain' }), 'utf8');
  const store3 = new ConfigStore(dirLegacy, { secretCrypto: crypto });
  assert.equal(store3.get().apiKey, 'AIzaLegacyPlain');
  const migratedDisk = JSON.parse(fs.readFileSync(store3.filePath, 'utf8'));
  assert.equal(migratedDisk.apiKey, '');
  assert.ok(migratedDisk.apiKeyEncrypted.startsWith('enc:'));

  // 4. N2 回归：钥匙串拒绝一次（decrypt 抛错）后再保存窗口位置，绝不清空磁盘上的 apiKeyEncrypted；恢复授权后可完整还原
  const failingCrypto = createSafeStorageCrypto({
    isEncryptionAvailable: () => true,
    encryptString: (plain) => Buffer.from(`cipher:${plain}`, 'utf8'),
    decryptString: () => { throw new Error('User denied Keychain access'); },
  });
  const lockedStore = new ConfigStore(dir, { secretCrypto: failingCrypto });
  assert.equal(lockedStore.get().apiKey, '');
  assert.equal(lockedStore.isApiKeyLocked(), true);
  lockedStore.update({ windowBounds: { width: 1280, height: 860 } });
  const diskAfterMove = JSON.parse(fs.readFileSync(lockedStore.filePath, 'utf8'));
  assert.ok(diskAfterMove.apiKeyEncrypted && diskAfterMove.apiKeyEncrypted.startsWith('enc:'), '保存其他设置时必须保留原密文');
  const recoveredStore = new ConfigStore(dir, { secretCrypto: crypto });
  assert.equal(recoveredStore.get().apiKey, 'AIzaSySecretKey12345');
  assert.equal(recoveredStore.isApiKeyLocked(), false);

  // 5. N2 回归：isEncryptionAvailable() 临时返回 false 时同样保留原密文
  const unavailableCrypto = createSafeStorageCrypto({
    isEncryptionAvailable: () => false,
    encryptString: () => Buffer.alloc(0),
    decryptString: () => '',
  });
  const unavailStore = new ConfigStore(dir, { secretCrypto: unavailableCrypto });
  assert.equal(unavailStore.isApiKeyLocked(), true);
  unavailStore.update({ theme: 'dark' });
  const recoveredAfterUnavail = new ConfigStore(dir, { secretCrypto: crypto });
  assert.equal(recoveredAfterUnavail.get().apiKey, 'AIzaSySecretKey12345');
});
