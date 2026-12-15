'use strict';

/**
 * 主进程冒烟测试：用一个模拟的 electron 模块加载 main.js，走一遍启动流程、
 * IPC、登录兼容模式、权限与弹窗策略，捕获只有运行时才会暴露的错误。
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('module');
const { EventEmitter } = require('events');
const fs = require('fs');
const os = require('os');
const path = require('path');

const rec = { opened: [], dialogs: [], loads: [], sent: [], appCalls: [], popups: 0, menus: [] };
let idc = 0;
const windows = [];
const perms = { ax: false, screen: 'denied' };

function makeWebContents() {
  const wc = new EventEmitter();
  Object.assign(wc, {
    id: ++idc,
    _url: '',
    ua: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) GeminiIntel/1.1.0 Chrome/140.0.7339.249 Electron/38.8.6 Safari/537.36',
    uaOverridden: false,
    send(ch, data) { rec.sent.push([ch, data]); },
    loadURL(u, opts) { wc._url = u; rec.loads.push({ id: wc.id, url: u, opts }); return Promise.resolve(); },
    loadFile(f) { wc._url = `file://${f}`; return Promise.resolve(); },
    getURL() { return wc._url; },
    isDestroyed: () => false,
    focus() {}, reload() {}, paste() {},
    executeJavaScript: async () => true,
    setWindowOpenHandler(fn) { wc.windowOpenHandler = fn; },
    setUserAgent(ua) { wc.ua = ua; wc.uaOverridden = true; },
    getUserAgent() { return wc.ua; },
    navigationHistory: { canGoBack: () => true, canGoForward: () => true, goBack() { rec.nav = (rec.nav || []).concat('back'); }, goForward() { rec.nav = (rec.nav || []).concat('forward'); } },
    findInPage(text, opts) { rec.finds = (rec.finds || []).concat({ text, opts }); return 1; },
    stopFindInPage(action) { rec.stopFinds = (rec.stopFinds || []).concat(action); },
    getZoomLevel: () => 0, setZoomLevel() {}, toggleDevTools() {},
    zoom: 1,
    setZoomFactor(f) { wc.zoom = f; },
    getZoomFactor() { return wc.zoom; },
    backgroundThrottling: true,
    setBackgroundThrottling(allowed) { wc.backgroundThrottling = Boolean(allowed); },
  });
  return wc;
}

class BrowserWindow extends EventEmitter {
  constructor(opts) {
    super();
    this.opts = opts;
    this.webContents = makeWebContents();
    this.children = [];
    this.contentView = { addChildView: (v) => this.children.push(v) };
    this.visible = false;
    this.destroyed = false;
    windows.push(this);
  }
  loadFile(f) { return this.webContents.loadFile(f); }
  loadURL(u, o) { return this.webContents.loadURL(u, o); }
  isDestroyed() { return this.destroyed; }
  show() { this.visible = true; }
  hide() { this.visible = false; }
  focus() {}
  isVisible() { return this.visible; }
  isFocused() { return this.visible; }
  isMinimized() { return false; }
  restore() {}
  getContentSize() { return [1140, 780]; }
  getSize() { return [1140, 780]; }
  getPosition() { return this._pos || [100, 100]; }
  getContentPosition() { return this._pos || [100, 100]; }
  getBounds() {
    const [x, y] = this._pos || [100, 100];
    return { x, y, width: 1140, height: 780 };
  }
  setPosition(x, y) { this.pos = [x, y]; this._pos = [x, y]; }
  setSize(w, h) { this.size = [w, h]; }
  isFullScreen() { return false; }
  setAlwaysOnTop(v) { this.aot = v; }
  isAlwaysOnTop() { return Boolean(this.aot); }
  setVisibleOnAllWorkspaces(v, opts) { this.workspaceCalls = (this.workspaceCalls || []).concat([{ v, opts }]); }
  setBackgroundColor(c) { this.bg = c; }
  close() { this.destroyed = true; this.emit('closed'); }
}

class WebContentsView {
  constructor(opts) { this.opts = opts; this.webContents = makeWebContents(); }
  setBounds(b) { this.bounds = b; }
}

const sessions = new Map();
function makeSession(name) {
  if (!sessions.has(name)) {
    sessions.set(name, {
      name,
      proxies: [],
      async setProxy(c) { this.proxies.push(c); },
      async closeAllConnections() {},
      setPermissionRequestHandler(fn) { this.permissionHandler = fn; },
      webRequest: { onBeforeSendHeaders(filter, fn) { sessions.get(name).headerHook = { filter, fn }; } },
      fetch: async () => new Response('{}'),
      async clearStorageData() { this.cleared = true; },
      async clearCache() {},
    });
  }
  return sessions.get(name);
}

let resolveReady;
const app = new EventEmitter();
Object.assign(app, {
  name: 'Gemini Intel',
  whenReady: () => new Promise((r) => { resolveReady = r; }),
  setName() {},
  requestSingleInstanceLock: () => true,
  getPath: () => fs.mkdtempSync(path.join(os.tmpdir(), 'gi-main-')),
  setPath(name, value) { rec.paths = { ...(rec.paths || {}), [name]: value }; },
  getVersion: () => '1.5.0',
  setAboutPanelOptions(o) { rec.about = o; },
  setActivationPolicy(p) { rec.activationPolicy = p; },
  commandLine: { appendSwitch(k) { (rec.switches = rec.switches || []).push(k); } },
  dock: {
    show() { rec.dockShown = true; },
    setMenu(m) { rec.dockMenu = m; },
  },
  hide() { rec.appCalls.push('hide'); },
  show() { rec.appCalls.push('show'); },
  focus() { rec.appCalls.push('focus'); },
  quit() { rec.appCalls.push('quit'); },
});

const ipcHandlers = new Map();
const ipcListeners = new Map();
const nativeTheme = Object.assign(new EventEmitter(), { themeSource: 'system', shouldUseDarkColors: false });
let tray = null;
const electronMock = {
  app,
  BrowserWindow,
  WebContentsView,
  Tray: class extends EventEmitter {
    constructor() { super(); tray = this; this.title = ''; }
    setToolTip() {}
    setTitle(t) { this.title = t; }
    popUpContextMenu(m) { rec.popups += 1; this.lastMenu = m; }
    setContextMenu() { throw new Error('不应调用 setContextMenu'); }
  },
  Menu: {
    buildFromTemplate: (template) => ({ template }),
    setApplicationMenu: (m) => rec.menus.push(m),
  },
  dialog: { showMessageBox: async (...args) => { rec.dialogs.push(args[args.length - 1]); return { response: 0 }; } },
  desktopCapturer: { getSources: async () => { rec.screenRequests = (rec.screenRequests || 0) + 1; return []; } },
  globalShortcut: { register: (accel) => !/F24/.test(accel), unregisterAll() {} },
  ipcMain: { handle: (ch, fn) => ipcHandlers.set(ch, fn), on: (ch, fn) => ipcListeners.set(ch, fn) },
  nativeTheme,
  clipboard: {
    readImage: () => ({ isEmpty: () => true }), readText: () => '', readHTML: () => '', readRTF: () => '',
    availableFormats: () => [], writeText() {}, write() {}, clear() {}, writeImage() {},
  },
  nativeImage: { createFromPath: () => ({ setTemplateImage() {}, isEmpty: () => false }) },
  net: { fetch: async () => new Response('{}') },
  protocol: {
    registerSchemesAsPrivileged: (schemes) => { rec.privilegedSchemes = schemes; },
    handle: (scheme, handler) => { (rec.protocolHandlers = rec.protocolHandlers || new Map()).set(scheme, handler); },
  },
  screen: {
    getPrimaryDisplay: () => ({ bounds: { x: 0, y: 0, width: 1440, height: 900 }, workArea: { x: 0, y: 25, width: 1440, height: 875 }, size: { width: 1440, height: 900 }, scaleFactor: 2 }),
    getAllDisplays: () => [
      { bounds: { x: 0, y: 0, width: 1440, height: 900 }, workArea: { x: 0, y: 25, width: 1440, height: 875 }, size: { width: 1440, height: 900 }, scaleFactor: 2 },
      { bounds: { x: 1920, y: 0, width: 1920, height: 1080 }, workArea: { x: 1920, y: 25, width: 1920, height: 1055 }, size: { width: 1920, height: 1080 }, scaleFactor: 2 },
    ],
    getDisplayMatching: (bounds) => (
      bounds && bounds.x >= 1920
        ? { bounds: { x: 1920, y: 0, width: 1920, height: 1080 }, workArea: { x: 1920, y: 25, width: 1920, height: 1055 }, size: { width: 1920, height: 1080 }, scaleFactor: 2 }
        : { bounds: { x: 0, y: 0, width: 1440, height: 900 }, workArea: { x: 0, y: 25, width: 1440, height: 875 }, size: { width: 1440, height: 900 }, scaleFactor: 2 }
    ),
    getCursorScreenPoint: () => ({ x: 0, y: 0 }),
  },
  safeStorage: {
    isEncryptionAvailable: () => false,
  },
  session: { fromPartition: makeSession, defaultSession: makeSession('default') },
  shell: { openExternal: async (u) => { rec.opened.push(u); } },
  systemPreferences: {
    isTrustedAccessibilityClient: () => perms.ax,
    getMediaAccessStatus: () => perms.screen,
  },
};

const origLoad = Module._load;
Module._load = function load(request, ...rest) {
  if (request === 'electron') return electronMock;
  return origLoad.call(this, request, ...rest);
};
Object.defineProperty(process, 'platform', { value: 'darwin' });

const fileEvent = { senderFrame: { url: 'gemini-ui://app/shell.html' } };
const invoke = (ch, ...args) => ipcHandlers.get(ch)(fileEvent, ...args);
const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));

let mainWin;
let gemini;

test('启动：创建窗口、会话与 IPC，且不覆盖 UA', async () => {
  require('../src/main/main.js');
  resolveReady();
  await tick(20);
  mainWin = windows[0];
  assert.ok(mainWin, '主窗口已创建');
  gemini = mainWin.children[0];
  assert.ok(gemini instanceof WebContentsView);
  assert.equal(gemini.webContents.uaOverridden, false, '主视图不应覆盖 UA');
  const load = rec.loads.find((l) => l.id === gemini.webContents.id);
  assert.equal(load.url, 'https://gemini.google.com/app');
  assert.equal(load.opts, undefined, 'loadURL 不应带 userAgent');
  const ses = sessions.get('persist:gemini');
  assert.ok(ses.permissionHandler && ses.headerHook);
  assert.ok(sessions.get('gemini-intel-api').proxies.length, 'API 会话也应用了代理');
  assert.ok(ipcHandlers.size >= 20);
  assert.ok(rec.menus.length >= 1);
  // 显示名为 Gemini；内部数据目录保持 Gemini Intel（保留登录状态）
  assert.match(rec.paths.userData, /Gemini Intel$/);
  assert.equal(rec.about.applicationName, 'Gemini');
  assert.equal(mainWin.opts.title, 'Gemini');
  assert.equal(mainWin.opts.vibrancy, undefined, '扁平化风格主窗口不应启用液态玻璃 vibrancy');
  assert.equal(mainWin.opts.backgroundColor, '#f9f8f8', '浅色默认底色应与 Gemini 页面底色一致');
  assert.equal(rec.activationPolicy, 'regular', 'macOS 启动应保持 regular 激活策略以在 Dock 显示');
  assert.equal(rec.dockShown, true, 'macOS 启动时应调用 app.dock.show()');
  assert.ok(rec.dockMenu, '应设置 Dock 菜单');
  assert.equal(mainWin.workspaceCalls, undefined, '默认非置顶启动不应调用 setVisibleOnAllWorkspaces');
  assert.ok(rec.switches.includes('enable-smooth-scrolling'), '应开启平滑滚动');
  assert.equal(rec.switches.includes('enable-gpu-rasterization'), false, '不应强制开启绕过老 Intel 核显黑名单的 enable-gpu-rasterization');
  assert.equal(rec.switches.includes('enable-zero-copy'), false, '不应强制开启 enable-zero-copy');
  const appMenu = rec.menus[0].template[0].submenu.map((i) => i.label).filter(Boolean);
  assert.ok(appMenu.includes('退出 Gemini') && appMenu.includes('关于 Gemini'));
});

test('窗口置顶：绝不传入 visibleOnFullScreen: true（防止隐藏 Dock 图标）', async () => {
  const next = await invoke('window:toggle-always-on-top');
  assert.equal(next, true);
  const lastCall = mainWin.workspaceCalls[mainWin.workspaceCalls.length - 1];
  assert.equal(lastCall.v, true);
  assert.equal(lastCall.opts, undefined, '不应传 visibleOnFullScreen 以免隐藏 Dock 图标');
  await invoke('window:toggle-always-on-top');
});

test('IPC：拒绝非本地页面调用（仅允许 gemini-ui://app/，拦截 https 与 file://）', async () => {
  assert.throws(() => ipcHandlers.get('app:get-state')({ senderFrame: { url: 'https://gemini.google.com/app' } }), /拒绝/);
  assert.throws(() => ipcHandlers.get('app:get-state')({ senderFrame: { url: 'file:///tmp/evil.html' } }), /拒绝/);
  assert.throws(() => ipcHandlers.get('app:get-state')({ senderFrame: null }), /拒绝/);
  const state = await invoke('app:get-state');
  assert.equal(state.loginMode, 'native');
  assert.equal(state.cuRunning, false);

  // 验证 gemini-ui:// 安全自定义协议：正确提供本地界面文件并严格拦截图谋路径穿越的请求
  assert.ok(Array.isArray(rec.privilegedSchemes) && rec.privilegedSchemes[0].scheme === 'gemini-ui');
  assert.equal(rec.privilegedSchemes[0].privileges.standard, true);
  assert.equal(rec.privilegedSchemes[0].privileges.secure, true);
  const uiHandler = rec.protocolHandlers.get('gemini-ui');
  assert.equal(typeof uiHandler, 'function');
  const htmlRes = await uiHandler({ url: 'gemini-ui://app/shell.html' });
  assert.equal(htmlRes.status, 200);
  assert.match(htmlRes.headers.get('content-type'), /text\/html/);
  assert.match(await htmlRes.text(), /btn-settings/);
  const cssRes = await uiHandler({ url: 'gemini-ui://app/shell.css' });
  assert.equal(cssRes.status, 200);
  assert.match(cssRes.headers.get('content-type'), /text\/css/);
  const jsRes = await uiHandler({ url: 'gemini-ui://app/settings.js' });
  assert.equal(jsRes.status, 200);
  assert.match(jsRes.headers.get('content-type'), /javascript/);
  assert.equal((await uiHandler({ url: 'gemini-ui://app/../main/main.js' })).status, 403);
  assert.equal((await uiHandler({ url: 'gemini-ui://app/%2e%2e/main/main.js' })).status, 403);
  assert.equal((await uiHandler({ url: 'gemini-ui://evil/shell.html' })).status, 403);
});

test('权限：敏感权限只给 Gemini 源，其余保持默认允许', () => {
  const h = sessions.get('persist:gemini').permissionHandler;
  const ask = (perm, url) => new Promise((r) => h(null, perm, r, { requestingUrl: url }));
  return Promise.all([
    ask('media', 'https://gemini.google.com/app').then((v) => assert.equal(v, true)),
    ask('media', 'https://evil.example/').then((v) => assert.equal(v, false)),
    ask('clipboard-read', 'https://accounts.google.com/').then((v) => assert.equal(v, false)),
    ask('storage-access', 'https://accounts.google.com/').then((v) => assert.equal(v, true)),
    ask('openExternal', 'https://gemini.google.com/app').then((v) => assert.equal(v, false)),
  ]);
});

test('弹窗：外链走系统浏览器，危险协议直接丢弃，登录弹窗允许', () => {
  const open = gemini.webContents.windowOpenHandler;
  assert.equal(open({ url: 'https://example.com/a' }).action, 'deny');
  assert.equal(open({ url: 'file:///etc/passwd' }).action, 'deny');
  assert.equal(open({ url: 'https://accounts.google.com/o/oauth2/auth' }).action, 'allow');
  assert.deepEqual(rec.opened, ['https://example.com/a']);
});

test('Google 拒绝登录时弹出引导，并可一键切到兼容模式', async () => {
  gemini.webContents.emit('did-navigate', {}, 'https://accounts.google.com/v3/signin/rejected');
  await tick(10);
  assert.equal(rec.dialogs.length, 1);
  assert.match(rec.dialogs[0].message, /拒绝/);
  const state = await invoke('app:get-state');
  assert.equal(state.loginMode, 'firefox', '点击按钮后切换为兼容模式');
});

test('兼容模式：登录跳转被转入独立 Firefox 窗口，完成后回到 Gemini', async () => {
  const before = windows.length;
  let prevented = false;
  const ev = { url: 'https://accounts.google.com/ServiceLogin?continue=https://gemini.google.com/app', isMainFrame: true, preventDefault: () => { prevented = true; } };
  gemini.webContents.emit('will-navigate', ev, ev.url);
  assert.ok(prevented);
  assert.equal(windows.length, before + 1);
  const loginWin = windows[windows.length - 1];
  assert.match(loginWin.webContents.ua, /Firefox\/\d+\.0$/);
  assert.equal(loginWin.opts.webPreferences.partition, 'persist:gemini');

  // 静默会话检查不弹窗
  let prevented2 = false;
  gemini.webContents.emit('will-redirect', { url: 'https://accounts.google.com/ServiceLogin?passive=1209600', isMainFrame: true, preventDefault: () => { prevented2 = true; } });
  assert.equal(prevented2, false);

  // 请求头改写只作用于登录窗口
  const hook = sessions.get('persist:gemini').headerHook;
  const rewrite = (webContentsId) => new Promise((r) => hook.fn({ webContentsId, requestHeaders: { 'User-Agent': 'orig', 'sec-ch-ua': 'x' } }, (res) => r(res.requestHeaders)));
  const forLogin = await rewrite(loginWin.webContents.id);
  assert.match(forLogin['User-Agent'], /Firefox/);
  assert.equal(forLogin['sec-ch-ua'], undefined);
  const forMain = await rewrite(gemini.webContents.id);
  assert.equal(forMain['User-Agent'], 'orig');

  // 登录完成：跳回 gemini.google.com
  let prevented3 = false;
  loginWin.webContents.emit('will-redirect', { url: 'https://gemini.google.com/app', isMainFrame: true, preventDefault: () => { prevented3 = true; } });
  await tick(5);
  assert.ok(prevented3);
  assert.ok(loginWin.destroyed, '登录窗口已关闭');
  assert.equal(rec.loads[rec.loads.length - 1].url, 'https://gemini.google.com/app');
});

test('设置保存：快捷键冲突会被报告；菜单随配置重建', async () => {
  const menusBefore = rec.menus.length;
  const res = await invoke('config:save', { toggleShortcut: 'Alt+F24', loginMode: 'native' });
  assert.deepEqual(res.failedShortcuts, ['Alt+F24']);
  assert.equal(rec.menus.length, menusBefore + 1);
  const dup = await invoke('config:save', { toggleShortcut: 'Alt+Shift+S' });
  assert.deepEqual(dup.failedShortcuts, ['Alt+Shift+S']);
  const featureMenu = rec.menus[rec.menus.length - 1].template.find((m) => m.label === '功能');
  const screenshotItem = featureMenu.submenu[0];
  assert.equal(screenshotItem.registerAccelerator, false);
  assert.ok(!JSON.stringify(featureMenu).includes('CommandOrControl+Shift+V'));
});

test('Computer Use：缺 Key、缺权限给出明确错误；启动后隐藏应用并在结束时上报', async () => {
  assert.throws(() => invoke('cu:start', '打开计算器'), /API Key/);
  await invoke('config:save', { apiKey: 'k' });
  assert.throws(() => invoke('cu:start', '打开计算器'), /辅助功能、屏幕录制/);
  perms.ax = true;
  perms.screen = 'granted';
  rec.appCalls.length = 0;
  const r = await invoke('cu:start', '打开计算器');
  assert.deepEqual(r, { started: true });
  // 在测试环境里 screencapture 不存在，任务会以错误结束 —— 关键是流程与事件正确
  for (let i = 0; i < 50; i += 1) {
    if (rec.sent.some(([ch, d]) => ch === 'cu:event' && d.type === 'finished')) break;
    await tick(20);
  }
  const fin = rec.sent.find(([ch, d]) => ch === 'cu:event' && d.type === 'finished');
  assert.ok(fin, '应收到 finished 事件');
  assert.equal(fin[1].status, 'error');
  assert.ok(rec.appCalls.indexOf('hide') >= 0, '执行前应 app.hide() 交还焦点');
  assert.ok(rec.appCalls.lastIndexOf('show') > rec.appCalls.indexOf('hide'), '结束后重新显示');
  assert.equal(tray.title, '');
  const state = await invoke('app:get-state');
  assert.equal(state.cuRunning, false);
});

test('托盘：左键与右键均弹出菜单，首项为「显示 Gemini 主界面」（不使用 setContextMenu）', () => {
  const beforePopups = rec.popups;
  mainWin.visible = false;
  tray.emit('click');
  assert.equal(rec.popups, beforePopups + 1, '左键点击应弹出菜单而非直接弹窗');
  assert.equal(mainWin.visible, false, '左键点击菜单栏图标不应直接突兀弹出主界面');

  tray.emit('right-click');
  assert.equal(rec.popups, beforePopups + 2, '右键点击同样弹出菜单');

  const items = tray.lastMenu.template.filter((i) => i.label);
  assert.equal(items[0].label, '显示 Gemini 主界面');
  assert.ok(items.some((i) => i.label === '偏好设置…'));
  items[0].click();
  assert.equal(mainWin.visible, true, '点击「显示 Gemini 主界面」后应显示主窗口');
});

test('子框架加载失败不弹错误提示', () => {
  const n = rec.sent.length;
  gemini.webContents.emit('did-fail-load', {}, -105, 'NAME_NOT_RESOLVED', 'https://ads.example/', false);
  assert.equal(rec.sent.length, n);
  gemini.webContents.emit('did-fail-load', {}, -105, 'NAME_NOT_RESOLVED', 'https://gemini.google.com/app', true);
  assert.equal(rec.sent.length, n + 1);
});

test('外观：主题写入 nativeTheme，主窗口同步纯扁平实色底色', async () => {
  assert.equal(nativeTheme.themeSource, 'system');
  await invoke('app:set-theme', 'dark');
  assert.equal(nativeTheme.themeSource, 'dark');
  nativeTheme.shouldUseDarkColors = true;
  nativeTheme.emit('updated');
  assert.equal(mainWin.bg, '#131314');
  await invoke('app:set-theme', 'light');
  nativeTheme.shouldUseDarkColors = false;
  nativeTheme.emit('updated');
  assert.equal(mainWin.bg, '#f9f8f8');
  const viewMenu = rec.menus[rec.menus.length - 1].template.find((m) => m.label === '显示');
  const themeMenu = viewMenu.submenu.find((i) => i.label === '外观');
  assert.equal(themeMenu.submenu.find((i) => i.checked).label, '浅色');
  assert.equal((await invoke('app:get-state')).theme, 'light');
});

test('Gemini 视图挂载隔离 preload，工具栏高度 52', () => {
  assert.match(gemini.opts.webPreferences.preload, /gemini-preload\.js$/);
  assert.equal(gemini.bounds.y, 52);
});

test('页面配色同步：只接受 Gemini 视图的采样，并按页面缩放换算侧边栏宽度', async () => {
  const listener = ipcListeners.get('gemini:page-theme');
  const before = rec.sent.filter(([ch]) => ch === 'app:page-theme').length;
  listener({ sender: mainWin.webContents }, { main: 'rgb(1, 2, 3)', side: 'rgb(1, 2, 3)', sideWidth: 1 });
  listener({ sender: gemini.webContents }, { main: 'red', side: 'rgb(1, 2, 3)', sideWidth: 1 });
  assert.equal(rec.sent.filter(([ch]) => ch === 'app:page-theme').length, before, '伪造/非法数据被忽略');

  gemini.webContents.zoom = 1;
  listener({ sender: gemini.webContents }, { main: 'rgb(249, 248, 248)', side: 'rgb(255, 255, 255)', sideWidth: 308, dark: false });
  const last = rec.sent.filter(([ch]) => ch === 'app:page-theme').pop()[1];
  assert.deepEqual(last, { main: 'rgb(249, 248, 248)', side: 'rgb(255, 255, 255)', sideWidth: 308, dark: false });
  const align = rec.sent.filter(([ch]) => ch === 'gemini:divider-align').pop()[1];
  assert.deepEqual(align, { windowSideWidth: 308, zoom: 1 });
  assert.equal(mainWin.bg, 'rgb(249, 248, 248)');
  const state = await invoke('app:get-state');
  assert.equal(state.pageTheme.sideWidth, 308);

  // 离开 Gemini（登录页）时清除采样并同步导航状态
  const themeSentBefore = rec.sent.filter(([ch]) => ch === 'app:page-theme').length;
  gemini.webContents.emit('did-navigate', {}, 'https://accounts.google.com/v3/signin/identifier');
  const themeEvents = rec.sent.filter(([ch]) => ch === 'app:page-theme');
  assert.equal(themeEvents.length, themeSentBefore + 1);
  assert.equal(themeEvents[themeEvents.length - 1][1], null);
  gemini.webContents.zoom = 1;
});

test('字号偏好与页面缩放：dom-ready 推送偏好，加载完成应用缩放，保存后即时更新', async () => {
  rec.sent.length = 0;
  gemini.webContents.emit('dom-ready');
  assert.deepEqual(rec.sent.find(([ch]) => ch === 'gemini:prefs')[1], {
    sidebarFont: 'match',
    sidebarFontSize: 14,
    sidebarWidth: null,
    sidebarSelectedBold: false,
    archivedConversations: [],
    archivedConversationTitleHashes: {},
    showArchivedConversations: false,
    antigravityFont: true,
    hideDownloadAppPromo: true,
    nativeAccountPopover: true,
    pageZoom: 1,
  });
  await invoke('config:save', { sidebarFont: 'custom', sidebarFontSize: 16.5, pageZoom: 1.2 });
  assert.deepEqual(rec.sent.filter(([ch]) => ch === 'gemini:prefs').pop()[1], {
    sidebarFont: 'custom',
    sidebarFontSize: 16.5,
    sidebarWidth: null,
    sidebarSelectedBold: false,
    archivedConversations: [],
    archivedConversationTitleHashes: {},
    showArchivedConversations: false,
    antigravityFont: true,
    hideDownloadAppPromo: true,
    nativeAccountPopover: true,
    pageZoom: 1.2,
  });
  // 滑块实时预览不会落盘，WebContents 整体保持 100%（侧栏不缩放），且先后拖动两个滑块时保留未保存的前一项预览值
  await invoke('app:preview-appearance', { sidebarFont: 'custom', sidebarFontSize: 18 });
  await invoke('app:preview-appearance', { pageZoom: 1.35 });
  assert.equal(gemini.webContents.zoom, 1, '整页 WebContents 缩放应保持 1 以保护侧边栏不变');
  const previewPrefs = rec.sent.filter(([ch]) => ch === 'gemini:prefs').pop()[1];
  assert.equal(previewPrefs.sidebarFont, 'custom', '拖动对话区缩放时不应覆盖未保存的侧边栏字号模式');
  assert.equal(previewPrefs.sidebarFontSize, 18, '拖动对话区缩放时不应把未保存的侧边栏字号还原');
  assert.equal(previewPrefs.pageZoom, 1.35);

  // 保存成功后设置页不再自动关闭（由用户手动退出）
  const settingsJs = fs.readFileSync(path.join(__dirname, '..', 'src', 'renderer', 'settings.js'), 'utf8');
  assert.ok(!/setTimeout\([^)]*closeSettings/.test(settingsJs), '保存设置后不应定时自动关闭设置窗口');

  await invoke('config:save', { sidebarSelectedBold: true, antigravityFont: false, hideDownloadAppPromo: false, nativeAccountPopover: false });
  assert.deepEqual(rec.sent.filter(([ch]) => ch === 'gemini:prefs').pop()[1], {
    sidebarFont: 'custom',
    sidebarFontSize: 16.5,
    sidebarWidth: null,
    sidebarSelectedBold: true,
    archivedConversations: [],
    archivedConversationTitleHashes: {},
    showArchivedConversations: false,
    antigravityFont: false,
    hideDownloadAppPromo: false,
    nativeAccountPopover: false,
    pageZoom: 1.2,
  });
  assert.equal(gemini.webContents.zoom, 1);
  gemini.webContents.zoom = 1.5;
  gemini.webContents.emit('did-finish-load');
  assert.equal(gemini.webContents.zoom, 1, '页面加载完成后重置 WebContents 为 1，仅对话框内容缩放');
  assert.equal(rec.sent.filter(([ch]) => ch === 'gemini:prefs').pop()[1].pageZoom, 1.2);
});

test('本地原生扁平弹层（账号卡片与侧栏更多/设置菜单）及侧栏嵌入首页按钮', async () => {
  await invoke('config:save', { nativeAccountPopover: true });
  const beforeWins = windows.length;
  const openListener = ipcListeners.get('gemini:open-account-popover');
  openListener({ sender: gemini.webContents }, {
    mode: 'account',
    anchorRect: { left: 16, top: 680, right: 220, bottom: 724 },
    profile: { name: 'Alex', email: 'alex@example.com', plan: 'Pro', avatarUrl: '' },
  });
  assert.equal(windows.length, beforeWins + 1);
  const pop = windows[windows.length - 1];
  assert.equal(pop.opts.vibrancy, undefined, '扁平化风格弹层不应启用 vibrancy');
  assert.equal(pop.visible, true);
  assert.equal(rec.sent.filter(([ch]) => ch === 'account:data').pop()[1].profile.name, 'Alex');

  // 切换到侧边栏「更多」0ms 原生弹层模式并导航到 Gems / 回退原版菜单
  openListener({ sender: gemini.webContents }, {
    mode: 'more',
    anchorRect: { left: 16, top: 260, right: 220, bottom: 300 },
    triggerLabel: '更多',
  });
  assert.equal(rec.sent.filter(([ch]) => ch === 'account:data').pop()[1].mode, 'more');
  assert.deepEqual(pop.size, [296, 360]);

  await invoke('account:action', 'nav-gems');
  assert.equal(rec.loads[rec.loads.length - 1].url, 'https://gemini.google.com/gems/view');
  assert.equal(pop.visible, false);

  await invoke('account:action', 'open-web-more');
  assert.equal(rec.sent[rec.sent.length - 1][0], 'gemini:open-web-more-menu');

  // 嵌入式侧边栏「回到首页」按钮 IPC 校验：忽略伪造 sender，允许 geminiView
  const goHome = ipcListeners.get('gemini:go-home');
  const loadsBefore = rec.loads.length;
  goHome({ sender: mainWin.webContents });
  assert.equal(rec.loads.length, loadsBefore, '非 Gemini 视图发出的 gemini:go-home 应被忽略');
  goHome({ sender: gemini.webContents });
  assert.equal(rec.loads[rec.loads.length - 1].url, 'https://gemini.google.com/app');

  // 侧边栏拖拽宽度持久化：忽略伪造 sender，接受 geminiView 并在 170..600 范围内裁剪
  const saveWidth = ipcListeners.get('gemini:save-sidebar-width');
  saveWidth({ sender: mainWin.webContents }, 420);
  assert.equal((await invoke('config:get')).sidebarWidth, null, '非 Gemini 视图不应修改 sidebarWidth');
  saveWidth({ sender: gemini.webContents }, 420);
  assert.equal((await invoke('config:get')).sidebarWidth, 420);
  saveWidth({ sender: gemini.webContents }, 999);
  assert.equal((await invoke('config:get')).sidebarWidth, 600);
  saveWidth({ sender: gemini.webContents }, null);
  assert.equal((await invoke('config:get')).sidebarWidth, null);

  // 同步首帧偏好查询 IPC：仅回应 geminiView，确保 document-start 零帧拿到缩放与去推广配置
  const getInitial = ipcListeners.get('gemini:get-initial-prefs');
  const forgedEv = { sender: mainWin.webContents, returnValue: undefined };
  getInitial(forgedEv);
  assert.equal(forgedEv.returnValue, null);
  const validEv = { sender: gemini.webContents, returnValue: undefined };
  getInitial(validEv);
  assert.equal(validEv.returnValue.pageZoom, 1.2);
  assert.equal(validEv.returnValue.nativeAccountPopover, true);

  // 打开屏幕录制授权页时应主动调用 desktopCapturer.getSources 触发系统注册
  const beforeReq = rec.screenRequests || 0;
  assert.equal(await invoke('macos:open-permission-pane', 'screen'), true);
  assert.equal(rec.screenRequests, beforeReq + 1);
  assert.ok(ipcHandlers.has('macos:repair-permissions'), '应暴露一键修复权限 IPC');

  // 归档对话列表与筛选「归档」开关持久化（仅接受 geminiView sender）
  const saveArchived = ipcListeners.get('gemini:save-archived-conversations');
  const saveShowArch = ipcListeners.get('gemini:save-show-archived');
  saveArchived({ sender: mainWin.webContents }, ['id:forged123']);
  assert.deepEqual((await invoke('config:get')).archivedConversations, []);
  const { hashArchiveTitle } = require('../src/main/config');
  saveArchived({ sender: gemini.webContents }, ['id:5f8a2c91e0b34d12', 'title:示例对话']);
  assert.deepEqual((await invoke('config:get')).archivedConversations, ['id:5f8a2c91e0b34d12', 'title:示例对话']);
  saveArchived({ sender: gemini.webContents }, {
    ids: ['id:5f8a2c91e0b34d12'],
    titleHashes: { 'id:5f8a2c91e0b34d12': hashArchiveTitle('项目架构设计评审'), 'id:stale0000': hashArchiveTitle('应自动清理') },
  });
  assert.deepEqual((await invoke('config:get')).archivedConversations, ['id:5f8a2c91e0b34d12']);
  assert.deepEqual((await invoke('config:get')).archivedConversationTitleHashes, { 'id:5f8a2c91e0b34d12': hashArchiveTitle('项目架构设计评审') });
  const saveArchTitles = ipcListeners.get('gemini:save-archived-titles');
  saveArchTitles({ sender: mainWin.webContents }, { 'id:5f8a2c91e0b34d12': '伪造修改' });
  assert.deepEqual((await invoke('config:get')).archivedConversationTitleHashes, { 'id:5f8a2c91e0b34d12': hashArchiveTitle('项目架构设计评审') });
  saveShowArch({ sender: mainWin.webContents }, true);
  assert.equal((await invoke('config:get')).showArchivedConversations, false);
  saveShowArch({ sender: gemini.webContents }, true);
  assert.equal((await invoke('config:get')).showArchivedConversations, true);
  saveArchived({ sender: gemini.webContents }, { ids: [], titleHashes: {} });
  assert.deepEqual((await invoke('config:get')).archivedConversationTitleHashes, {});
  saveShowArch({ sender: gemini.webContents }, false);
});

test('v2.2.0 回归：副屏浮层定位、动态高度、即时外观、导航查找与打包 Fuses/Entitlements 校验', async () => {
  const openListener = ipcListeners.get('gemini:open-account-popover');
  const pop = windows[windows.length - 1];

  // B3：主窗口在副屏（x=2200）时，原生浮层应定位在副屏而非被夹回主屏
  mainWin._pos = [2200, 120];
  openListener({ sender: gemini.webContents }, {
    mode: 'account',
    anchorRect: { left: 16, top: 600, right: 220, bottom: 640 },
    profile: { name: 'SecondaryMonitor' },
  });
  assert.ok(pop.pos[0] >= 1920, `副屏浮层 x 应 >= 1920，实际为 ${pop.pos[0]}`);

  // #28：动态高度调整 IPC
  await invoke('account:resize', 412);
  assert.deepEqual(pop.size, [296, 412]);
  mainWin._pos = [100, 100];

  // #21：外观即时保存 IPC
  const savedApp = await invoke('app:save-appearance', { sidebarFont: 'custom', sidebarFontSize: 16 });
  assert.equal(savedApp.ok, true);
  assert.equal((await invoke('config:get')).sidebarFontSize, 16);

  // #31 & #32：导航与 ⌘F 对话内查找 IPC
  assert.equal(await invoke('web:back'), true);
  assert.equal(await invoke('web:forward'), true);
  assert.deepEqual(rec.nav.slice(-2), ['back', 'forward']);
  const findRes = await invoke('web:find-in-page', 'Gemini', { forward: true });
  assert.equal(findRes.ok, true);
  assert.equal(rec.finds[rec.finds.length - 1].text, 'Gemini');
  await invoke('web:stop-find-in-page');
  assert.equal(rec.stopFinds[rec.stopFinds.length - 1], 'clearSelection');

  // #17：首次弹窗竞态——若弹层仍在加载，数据应排队待 did-finish-load 后再发
  pop.close();
  const prevWinCount = windows.length;
  const origLoadUrl = BrowserWindow.prototype.loadURL;
  BrowserWindow.prototype.loadURL = function patchedLoad(u, o) {
    this.webContents.isLoading = () => true;
    return origLoadUrl.call(this, u, o);
  };
  try {
    const beforeSend = rec.sent.filter(([ch]) => ch === 'account:data').length;
    openListener({ sender: gemini.webContents }, {
      mode: 'more',
      anchorRect: { left: 16, top: 240, right: 200, bottom: 280 },
      triggerLabel: '更多',
    });
    assert.equal(windows.length, prevWinCount + 1);
    const loadingPop = windows[windows.length - 1];
    assert.equal(rec.sent.filter(([ch]) => ch === 'account:data').length, beforeSend, '页面加载完成前不应提前发丢数据');
    loadingPop.webContents.isLoading = () => false;
    loadingPop.webContents.emit('did-finish-load');
    const afterSent = rec.sent.filter(([ch]) => ch === 'account:data');
    assert.equal(afterSent.length, beforeSend + 1, 'did-finish-load 后应立即补发排队数据');
    assert.equal(afterSent[afterSent.length - 1][1].mode, 'more');
  } finally {
    BrowserWindow.prototype.loadURL = origLoadUrl;
  }

  // P0 (#1 & #2)：验证 Fuses 安全配置、6 项 Entitlements 与 rcodesign 参数
  const signScript = require('../scripts/after-pack-sign');
  const { FuseV1Options } = require('@electron/fuses');
  assert.equal(signScript.FUSE_CONFIG[FuseV1Options.RunAsNode], false);
  assert.equal(signScript.FUSE_CONFIG[FuseV1Options.EnableCookieEncryption], true);
  assert.equal(signScript.FUSE_CONFIG[FuseV1Options.EnableNodeOptionsEnvironmentVariable], false);
  assert.equal(signScript.FUSE_CONFIG[FuseV1Options.EnableNodeCliInspectArguments], false);
  assert.equal(signScript.FUSE_CONFIG[FuseV1Options.EnableEmbeddedAsarIntegrityValidation], true);
  assert.equal(signScript.FUSE_CONFIG[FuseV1Options.OnlyLoadAppFromAsar], true);
  assert.equal(signScript.FUSE_CONFIG[FuseV1Options.GrantFileProtocolExtraPrivileges], false);

  const entXml = fs.readFileSync(signScript.ENTITLEMENTS_PATH, 'utf8');
  for (const key of [
    'com.apple.security.cs.allow-jit',
    'com.apple.security.cs.allow-unsigned-executable-memory',
    'com.apple.security.cs.disable-library-validation',
    'com.apple.security.device.audio-input',
    'com.apple.security.device.camera',
    'com.apple.security.automation.apple-events',
  ]) {
    assert.ok(entXml.includes(key), `entitlements 应包含 ${key}`);
  }
  const rArgs = signScript.buildRcodesignArgs('/tmp/Gemini.app', {
    cert: { p12Path: '/tmp/cert.p12', passPath: '/tmp/cert.pass' },
  });
  assert.ok(rArgs.includes('--p12-file') && rArgs.includes('--code-signature-flags') && rArgs.includes('runtime') && rArgs.includes('--entitlements-xml-file'));

  // #42：确认无用死代码 glass.js 已删除
  assert.equal(fs.existsSync(path.join(__dirname, '..', 'src', 'renderer', 'glass.js')), false);

  // macOS 图标规范校验：绝不在 icp4/icp5/icp6 写入 PNG（防系统设置小图标花屏），必须使用标准 s8mk+is32 / l8mk+il32 + ic07..ic14
  const icnsBuf = fs.readFileSync(path.join(__dirname, '..', 'assets', 'icon.icns'));
  assert.equal(icnsBuf.subarray(0, 4).toString('latin1'), 'icns');
  const chunkTags = new Set();
  for (let off = 8; off + 8 <= icnsBuf.length;) {
    const tag = icnsBuf.subarray(off, off + 4).toString('latin1');
    const len = icnsBuf.readUInt32BE(off + 4);
    assert.ok(len >= 8 && off + len <= icnsBuf.length, `非法 icns 分块 ${tag}`);
    chunkTags.add(tag);
    off += len;
  }
  for (const bad of ['icp4', 'icp5', 'icp6']) {
    assert.equal(chunkTags.has(bad), false, `icon.icns 不应包含易致 macOS 花屏的 ${bad} 分块`);
  }
  for (const good of ['s8mk', 'is32', 'l8mk', 'il32', 'ic07', 'ic08', 'ic09', 'ic10', 'ic11', 'ic12', 'ic13', 'ic14']) {
    assert.equal(chunkTags.has(good), true, `icon.icns 缺少标准分块 ${good}`);
  }

  // v2.3.0 回归：N3 findNext 语义、N4 严格签名开关、UI 确认卡 Retina/折叠详情与设置浮层拆项
  const shellJs = fs.readFileSync(path.join(__dirname, '..', 'src', 'renderer', 'shell.js'), 'utf8');
  assert.match(shellJs, /const isNewSession = !\(isFollowUp && q === findLastQuery\)/, 'N3: findNext 首次查找须传 true，续查须传 false');
  assert.match(shellJs, /devicePixelRatio/, 'UI#1: 确认卡缩略图须按 devicePixelRatio 适配 Retina');
  assert.match(shellJs, /const cssH = 120;/, 'UI#3: 确认卡缩略图高度应压缩至 120px 不挤压日志');
  const shellHtml = fs.readFileSync(path.join(__dirname, '..', 'src', 'renderer', 'shell.html'), 'utf8');
  assert.match(shellHtml, /<details id="confirm-raw-details"/, 'UI#2: 确认卡原始归一化参数应收进可折叠详情');
  const popHtml = fs.readFileSync(path.join(__dirname, '..', 'src', 'renderer', 'account-popover.html'), 'utf8');
  assert.match(popHtml, /<span>发送反馈<\/span>/, 'UI#4: 发送反馈应独立成项');
  assert.match(popHtml, /<span>打开原版网页设置<\/span>/, 'UI#4: 打开原版网页设置应独立成项');
  assert.equal(typeof signScript.isStableSigningRequired, 'function', 'N4: 应暴露稳定签名强制开关校验');
  const verifyScript = require('../scripts/verify-release');
  assert.equal(verifyScript.EXPECTED_ICNS_CHUNKS.length, 12);

  // v2.3.1 回归：可选「后台不休眠」开关默认关闭，开启后实时关闭 geminiView 后台节流且无需重启
  assert.equal(gemini.opts.webPreferences.backgroundThrottling, true, '默认应允许后台节流以兼顾笔记本续航');
  assert.equal(gemini.webContents.backgroundThrottling, true);
  await invoke('app:save-appearance', { keepAliveInBackground: true });
  assert.equal(gemini.webContents.backgroundThrottling, false, '开启后台不休眠后应立即调用 setBackgroundThrottling(false)');
  assert.equal((await invoke('app:get-state')).keepAliveInBackground, true);
  assert.equal((await invoke('config:get')).keepAliveInBackground, true);
  await invoke('config:save', { keepAliveInBackground: false });
  assert.equal(gemini.webContents.backgroundThrottling, true, '关闭后台不休眠后应立即恢复后台节流');
  assert.equal((await invoke('app:get-state')).keepAliveInBackground, false);

  // v2.4.0 回归：顶栏 Antigravity 风格 5 键（侧边栏开关 / 后退 / 前进 / 首页 / 搜索）与 IPC 联动
  assert.match(shellHtml, /id="btn-sidebar-toggle"/, '顶栏须包含侧边栏开关');
  assert.match(shellHtml, /id="btn-nav-back"/, '顶栏须包含后退按钮');
  assert.match(shellHtml, /id="btn-nav-forward"/, '顶栏须包含前进按钮');
  assert.match(shellHtml, /id="btn-nav-home"/, '顶栏须包含回到首页按钮');
  assert.match(shellHtml, /id="btn-web-search"/, '顶栏须包含搜索按钮');
  const shellCss = fs.readFileSync(path.join(__dirname, '..', 'src', 'renderer', 'shell.css'), 'utf8');
  assert.match(shellCss, /\.ag-icon-btn\s*\{/, '应定义 Antigravity 风格顶栏扁平图标按钮样式');
  assert.match(shellCss, /\.ag-icon-btn\.is-open \.ag-ico-sidebar \.sb-fill/, '侧边栏展开态应高亮左侧填充栏');

  const navState = await invoke('app:get-state');
  assert.equal(navState.canGoBack, true);
  assert.equal(navState.canGoForward, true);
  const sentBeforeTopbar = rec.sent.length;
  assert.equal(await invoke('web:toggle-sidebar'), true);
  assert.equal(await invoke('web:open-search'), true);
  const topbarChs = rec.sent.slice(sentBeforeTopbar).map(([ch]) => ch);
  assert.ok(topbarChs.includes('gemini:toggle-sidebar'), '顶栏切换侧边栏应通知 Gemini preload');
  assert.ok(topbarChs.includes('gemini:open-search'), '顶栏搜索按钮应通知 Gemini preload');

  const searchFallback = ipcListeners.get('gemini:open-search-fallback');
  assert.equal(typeof searchFallback, 'function');
  const loadsBeforeFallback = rec.loads.length;
  searchFallback({ sender: windows[0].webContents });
  assert.equal(rec.loads.length, loadsBeforeFallback, '非 Gemini 视图发出的 gemini:open-search-fallback 应被拒绝');
  searchFallback({ sender: gemini.webContents });
  assert.equal(rec.loads[rec.loads.length - 1].url, 'https://gemini.google.com/search');
});
