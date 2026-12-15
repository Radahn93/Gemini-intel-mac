'use strict';

const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const {
  app,
  BrowserWindow,
  WebContentsView,
  Tray,
  Menu,
  dialog,
  desktopCapturer,
  globalShortcut,
  ipcMain,
  clipboard,
  nativeImage,
  nativeTheme,
  net,
  protocol,
  safeStorage,
  screen,
  session,
  shell,
  systemPreferences,
} = require('electron');

const { ConfigStore, SUPPORTED_MODELS, createSafeStorageCrypto } = require('./config');
const { MacOSAutomation } = require('./macos-automation');
const { ComputerUseAgent } = require('./computer-use-agent');
const identity = require('./browser-identity');

const GEMINI_HOME_URL = 'https://gemini.google.com/app';
const GEMINI_SEARCH_URL = 'https://gemini.google.com/search';
const TOOLBAR_HEIGHT = 52;
const DRAWER_WIDTH = 400;
const GEMINI_PARTITION = 'persist:gemini';
// Computer Use 的 API 请求走独立的内存会话：带代理，但不携带 Google 账号 Cookie
const API_PARTITION = 'gemini-intel-api';
const IS_MAC = process.platform === 'darwin';
// 显示名改为 Gemini；内部名称保持 Gemini Intel：
// app.name 决定 userData 目录和钥匙串里的 Cookie 加密密钥（"<name> Safe Storage"），
// 改动会导致已登录的 Google 账号失效，所以只改对用户可见的名称。
const APP_DISPLAY_NAME = 'Gemini';
const APP_INTERNAL_NAME = 'Gemini Intel';
const APP_BUNDLE_ID = 'com.local.gemini-intel-desktop';
const UI_PROTOCOL = 'gemini-ui';
const UI_ORIGIN = `${UI_PROTOCOL}://app`;
const RENDERER_DIR = path.resolve(__dirname, '..', 'renderer');
const UI_MIME_TYPES = Object.freeze({
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.json': 'application/json; charset=utf-8',
});

// 配合 GrantFileProtocolExtraPrivileges=false 安全 Fuse：
// 本地界面（shell / settings / account-popover）统一通过标准安全自定义协议 gemini-ui://app/ 加载，
// 既保留标准非不透明安全源让严格 CSP ('self') 正常工作，又彻底避免任何 file:// 路径与特权风险。
if (protocol && typeof protocol.registerSchemesAsPrivileged === 'function') {
  protocol.registerSchemesAsPrivileged([
    {
      scheme: UI_PROTOCOL,
      privileges: {
        standard: true,
        secure: true,
        supportFetchAPI: true,
        corsEnabled: true,
      },
    },
  ]);
}

let uiProtocolRegistered = false;

function setupUiProtocol() {
  if (uiProtocolRegistered || !protocol || typeof protocol.handle !== 'function') return;
  uiProtocolRegistered = true;
  protocol.handle(UI_PROTOCOL, async (request) => {
    try {
      const rawUrl = String(request.url || '');
      const decodedUrl = decodeURIComponent(rawUrl);
      const u = new URL(rawUrl);
      if (u.hostname !== 'app' || rawUrl.includes('..') || decodedUrl.includes('..') || decodedUrl.includes('\\')) {
        return new Response('Forbidden', { status: 403 });
      }
      const rawPath = decodeURIComponent(u.pathname || '/');
      if (rawPath.includes('..') || rawPath.includes('\\') || rawPath.includes('\0')) {
        return new Response('Forbidden', { status: 403 });
      }
      const rel = rawPath.replace(/^\/+/, '');
      if (!rel) {
        return new Response('Not Found', { status: 404 });
      }
      const target = path.resolve(RENDERER_DIR, rel);
      if (!target.startsWith(`${RENDERER_DIR}${path.sep}`)) {
        return new Response('Forbidden', { status: 403 });
      }
      const data = await fs.promises.readFile(target);
      const ext = path.extname(target).toLowerCase();
      return new Response(data, {
        status: 200,
        headers: {
          'content-type': UI_MIME_TYPES[ext] || 'application/octet-stream',
          'cache-control': 'no-store',
        },
      });
    } catch {
      return new Response('Not Found', { status: 404 });
    }
  });
}

function loadRendererPage(win, fileName) {
  if (uiProtocolRegistered) {
    return win.loadURL(`${UI_ORIGIN}/${fileName}`);
  }
  return win.loadFile(path.join(RENDERER_DIR, fileName));
}

// 只有这些权限需要按来源把关；其余保持 Electron 默认（允许），避免误伤 Google 登录用到的存储访问等权限
const SENSITIVE_PERMISSIONS = new Set([
  'media', 'geolocation', 'notifications', 'midi', 'midiSysex', 'clipboard-read', 'display-capture',
  'mediaKeySystem', 'hid', 'serial', 'usb', 'openExternal', 'pointerLock', 'keyboardLock',
  'idle-detection', 'window-management', 'speaker-selection',
]);
const GEMINI_PERMISSIONS = new Set(['media', 'clipboard-read', 'notifications']);

let configStore = null;
let mainWindow = null;
let settingsWindow = null;
let loginWindow = null;
let accountPopoverWindow = null;
let accountPopoverReady = false;
let pendingPopoverData = null;
let lastPopoverAnchor = null;
let geminiView = null;
let tray = null;
let automation = null;
let cuAgent = null;
let drawerOpen = false;
let isQuitting = false;
let registeredShortcuts = {};
let cuProgress = null;
let lastRejectNoticeAt = 0;
let pageTheme = null; // Gemini 页面实际背景色（由 gemini-preload 采样）
let appearancePreview = null; // 设置页未保存时的实时预览增量，避免拖动另一滑块时覆盖已预览项
let resizeSaveTimer = null;

const DEFAULT_BG = { light: '#f9f8f8', dark: '#131314' };
const PAGE_COLOR_RE = /^rgb\(\d{1,3}, \d{1,3}, \d{1,3}\)$/;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function getGeminiSession() {
  return session.fromPartition(GEMINI_PARTITION);
}

function getApiSession() {
  return session.fromPartition(API_PARTITION);
}

function openExternalSafe(url) {
  if (identity.isSafeExternalUrl(url)) {
    shell.openExternal(url).catch(() => {});
  }
}

/** 兼容新旧两种导航事件参数格式 */
function navInfo(event, url, isInPlace, isMainFrame) {
  return {
    url: (event && event.url) || url || '',
    isMainFrame: event && typeof event.isMainFrame === 'boolean'
      ? event.isMainFrame
      : (typeof isMainFrame === 'boolean' ? isMainFrame : true),
  };
}

async function applyProxySettings(cfg, options = {}) {
  const { resetConnections = true } = options;
  let proxyConfig;
  if (cfg.proxyMode === 'direct') {
    proxyConfig = { mode: 'direct' };
  } else if (cfg.proxyMode === 'custom' && cfg.proxyUrl) {
    proxyConfig = {
      mode: 'fixed_servers',
      proxyRules: cfg.proxyUrl,
      proxyBypassRules: 'localhost,127.0.0.1,<local>',
    };
  } else {
    proxyConfig = { mode: 'system' };
  }
  await Promise.all([getGeminiSession(), getApiSession(), session.defaultSession].map(async (sess) => {
    try {
      await sess.setProxy(proxyConfig);
      if (resetConnections && typeof sess.closeAllConnections === 'function') {
        await sess.closeAllConnections();
      }
    } catch (err) {
      console.error('Failed to apply proxy:', err);
    }
  }));
}

function sendToast(message, level = 'info') {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('app:toast', { message, level });
  }
}

function getWebNavState() {
  if (!geminiView || geminiView.webContents.isDestroyed()) {
    return { canGoBack: false, canGoForward: false };
  }
  const wc = geminiView.webContents;
  const canGoBack = wc.navigationHistory && typeof wc.navigationHistory.canGoBack === 'function'
    ? Boolean(wc.navigationHistory.canGoBack())
    : Boolean(typeof wc.canGoBack === 'function' && wc.canGoBack());
  const canGoForward = wc.navigationHistory && typeof wc.navigationHistory.canGoForward === 'function'
    ? Boolean(wc.navigationHistory.canGoForward())
    : Boolean(typeof wc.canGoForward === 'function' && wc.canGoForward());
  return { canGoBack, canGoForward };
}

function buildState() {
  const cfg = configStore.get();
  const cu = cuAgent ? cuAgent.getStatus() : { running: false, canContinue: false, canResume: false };
  const nav = getWebNavState();
  return {
    alwaysOnTop: Boolean(mainWindow && !mainWindow.isDestroyed() && mainWindow.isAlwaysOnTop()),
    drawerOpen,
    canGoBack: nav.canGoBack,
    canGoForward: nav.canGoForward,
    cuRunning: cu.running,
    cuCanContinue: cu.canContinue,
    cuCanResume: cu.canResume,
    cuProgress,
    hasApiKey: Boolean(cfg.apiKey),
    apiKeyLocked: configStore.isApiKeyLocked(),
    keepAliveInBackground: Boolean(cfg.keepAliveInBackground),
    model: cfg.model,
    loginMode: cfg.loginMode,
    theme: cfg.theme,
    sidebarFont: cfg.sidebarFont,
    pageZoom: cfg.pageZoom,
    systemDark: nativeTheme.shouldUseDarkColors,
    pageTheme: pageThemeForShell(),
    supportedModels: SUPPORTED_MODELS,
    shortcuts: {
      toggleShortcut: cfg.toggleShortcut,
      screenshotShortcut: cfg.screenshotShortcut,
      clipboardShortcut: cfg.clipboardShortcut,
      stopComputerUseShortcut: cfg.stopComputerUseShortcut,
    },
    registeredShortcuts,
    platform: process.platform,
    arch: process.arch,
    electronVersion: process.versions.electron,
    chromeVersion: process.versions.chrome,
  };
}

/** 页面采样结果换算成窗口坐标（页面缩放会影响侧边栏宽度） */
function pageThemeForShell() {
  if (!pageTheme) return null;
  const zoom = geminiView && !geminiView.webContents.isDestroyed() ? geminiView.webContents.getZoomFactor() : 1;
  return { ...pageTheme, sideWidth: Math.round(pageTheme.sideWidth * zoom) };
}

/** 将主窗口算出的整数分界线坐标与当前 zoom 同步回 Gemini 视图，确保上下 1px 细线 0px 错位 */
function syncDividerToGemini() {
  if (!geminiView || geminiView.webContents.isDestroyed()) return;
  const zoom = geminiView.webContents.getZoomFactor() || 1;
  const windowSideWidth = pageTheme ? Math.round(pageTheme.sideWidth * zoom) : 0;
  geminiView.webContents.send('gemini:divider-align', { windowSideWidth, zoom });
}

function windowBackground() {
  if (pageTheme) return pageTheme.main;
  return nativeTheme.shouldUseDarkColors ? DEFAULT_BG.dark : DEFAULT_BG.light;
}

function applyTheme(cfg) {
  // 同时决定 Gemini 网页（prefers-color-scheme）、工具栏、设置窗口与系统控件的深浅色
  nativeTheme.themeSource = cfg.theme;
  refreshWindowBackgrounds();
}

function refreshWindowBackgrounds() {
  const bg = windowBackground();
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.setBackgroundColor(bg);
  if (settingsWindow && !settingsWindow.isDestroyed()) {
    settingsWindow.setBackgroundColor(nativeTheme.shouldUseDarkColors ? '#18191d' : '#f6f7f9');
  }
}

function buildGeminiPrefsPayload(override) {
  const cfg = configStore.get();
  const src = override ? { ...cfg, ...override } : cfg;
  return {
    sidebarFont: src.sidebarFont,
    sidebarFontSize: src.sidebarFontSize,
    sidebarWidth: src.sidebarWidth,
    sidebarSelectedBold: src.sidebarSelectedBold,
    archivedConversations: Array.isArray(src.archivedConversations) ? src.archivedConversations : [],
    archivedConversationTitleHashes: (src.archivedConversationTitleHashes && typeof src.archivedConversationTitleHashes === 'object' && !Array.isArray(src.archivedConversationTitleHashes))
      ? { ...src.archivedConversationTitleHashes }
      : {},
    showArchivedConversations: Boolean(src.showArchivedConversations),
    antigravityFont: src.antigravityFont,
    hideDownloadAppPromo: src.hideDownloadAppPromo,
    nativeAccountPopover: src.nativeAccountPopover,
    pageZoom: src.pageZoom,
  };
}

function sendGeminiPrefs(override) {
  if (!geminiView || geminiView.webContents.isDestroyed()) return;
  geminiView.webContents.send('gemini:prefs', buildGeminiPrefsPayload(override));
}

function applyPageZoom(factor) {
  if (!geminiView || geminiView.webContents.isDestroyed()) return;
  // WebContents 整体保持 100% 原始比例（左侧边栏与分界线绝不随之缩放），仅通过 preload 缩放右侧对话区内容
  geminiView.webContents.setZoomFactor(1);
  sendGeminiPrefs({ pageZoom: factor });
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('app:page-theme', pageThemeForShell());
  syncDividerToGemini();
}

function applyBackgroundThrottling(keepAlive) {
  if (!geminiView || geminiView.webContents.isDestroyed()) return;
  const allowed = !Boolean(keepAlive);
  if (typeof geminiView.webContents.setBackgroundThrottling === 'function') {
    geminiView.webContents.setBackgroundThrottling(allowed);
  }
}

function stepPageZoom(delta) {
  const current = configStore.get().pageZoom;
  const next = delta === 0 ? 1 : Math.round((current + delta) * 100) / 100;
  const saved = configStore.update({ pageZoom: next });
  applyPageZoom(saved.pageZoom);
  sendToast(`对话区缩放 ${Math.round(saved.pageZoom * 100)}%`, 'info');
}

function broadcastState() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  mainWindow.webContents.send('app:state-changed', buildState());
}

function layoutGeminiView() {
  if (!mainWindow || mainWindow.isDestroyed() || !geminiView) return;
  const [width, height] = mainWindow.getContentSize();
  geminiView.setBounds({
    x: 0,
    y: TOOLBAR_HEIGHT,
    width: Math.max(320, width - (drawerOpen ? DRAWER_WIDTH : 0)),
    height: Math.max(200, height - TOOLBAR_HEIGHT),
  });
}

function showAndFocusWindow() {
  if (!mainWindow || mainWindow.isDestroyed()) {
    createMainWindow();
  }
  if (mainWindow.isMinimized()) mainWindow.restore();
  if (IS_MAC) {
    app.show();
    app.focus({ steal: true });
  }
  mainWindow.show();
  mainWindow.focus();
  if (geminiView && !geminiView.webContents.isDestroyed()) {
    geminiView.webContents.focus();
  }
}

function toggleFloatingWindow() {
  if (!mainWindow || mainWindow.isDestroyed()) {
    createMainWindow();
    return;
  }
  if (mainWindow.isVisible() && mainWindow.isFocused()) {
    mainWindow.hide();
  } else {
    showAndFocusWindow();
    focusGeminiPromptEditor().catch(() => {});
  }
}

/**
 * Computer Use 执行动作前调用：
 * macOS 上仅 mainWindow.hide() 不会让出「前台应用」身份，键盘事件仍会发给本应用（被吞掉）。
 * app.hide() 会隐藏全部窗口并把激活状态交还给上一个应用。
 */
async function hideForAutomation() {
  if (IS_MAC) {
    app.hide();
  } else if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.hide();
  }
  await sleep(350);
}

async function focusGeminiPromptEditor() {
  if (!geminiView || geminiView.webContents.isDestroyed()) return false;
  geminiView.webContents.focus();
  try {
    return await geminiView.webContents.executeJavaScript(`
      (() => {
        const selectors = [
          'rich-textarea .ql-editor[contenteditable="true"]',
          'rich-textarea [contenteditable="true"]',
          'div[role="textbox"][contenteditable="true"]',
          'textarea[aria-label]',
          '[contenteditable="true"]'
        ];
        for (const sel of selectors) {
          const el = document.querySelector(sel);
          if (el && el.offsetParent !== null) {
            el.focus();
            el.click();
            return true;
          }
        }
        return false;
      })();
    `);
  } catch {
    return false;
  }
}

async function pasteIntoGemini() {
  await sleep(220);
  const focused = await focusGeminiPromptEditor();
  await sleep(80);
  if (geminiView && !geminiView.webContents.isDestroyed()) {
    geminiView.webContents.paste();
  }
  return focused;
}

async function triggerRegionScreenshotAsk() {
  if (mainWindow && !mainWindow.isDestroyed() && mainWindow.isVisible()) {
    mainWindow.hide();
    await sleep(200);
  }
  try {
    const res = await automation.captureInteractiveRegionToClipboard();
    showAndFocusWindow();
    if (!res.captured) {
      sendToast('已取消区域截图', 'info');
      return { ok: false, cancelled: true };
    }
    const focused = await pasteIntoGemini();
    sendToast(focused ? '截图已粘贴到 Gemini 输入框，输入问题即可提问' : '截图已复制，请点击 Gemini 输入框后按 ⌘V', 'success');
    return { ok: true };
  } catch (err) {
    showAndFocusWindow();
    sendToast(`截图失败：${err.message}`, 'error');
    return { ok: false, error: err.message };
  }
}

async function triggerSendClipboardToGemini() {
  const img = clipboard.readImage();
  const txt = clipboard.readText();
  showAndFocusWindow();
  if (img.isEmpty() && (!txt || !txt.trim())) {
    sendToast('当前剪贴板为空（无文本或图片）', 'warn');
    return { ok: false, empty: true };
  }
  await pasteIntoGemini();
  sendToast(img.isEmpty() ? '已将剪贴板文本粘贴到 Gemini' : '已将剪贴板图片粘贴到 Gemini', 'success');
  return { ok: true };
}

function stopComputerUse(reason) {
  if (cuAgent && cuAgent.isRunning()) {
    cuAgent.stop(reason);
    return true;
  }
  return false;
}

function registerGlobalShortcuts() {
  globalShortcut.unregisterAll();
  registeredShortcuts = {};
  const cfg = configStore.get();
  const bindings = [
    ['toggleShortcut', cfg.toggleShortcut, () => toggleFloatingWindow()],
    ['screenshotShortcut', cfg.screenshotShortcut, () => { triggerRegionScreenshotAsk(); }],
    ['clipboardShortcut', cfg.clipboardShortcut, () => { triggerSendClipboardToGemini(); }],
    ['stopComputerUseShortcut', cfg.stopComputerUseShortcut, () => {
      if (stopComputerUse('已通过全局快捷键紧急停止。')) showAndFocusWindow();
    }],
  ];
  const failed = [];
  const used = new Set();
  for (const [key, accel, handler] of bindings) {
    if (!accel) continue;
    if (used.has(accel.toLowerCase())) {
      registeredShortcuts[key] = false;
      failed.push(accel);
      continue;
    }
    let ok = false;
    try {
      ok = globalShortcut.register(accel, handler);
    } catch {
      ok = false;
    }
    registeredShortcuts[key] = ok;
    if (ok) used.add(accel.toLowerCase());
    else failed.push(accel);
  }
  broadcastState();
  return failed;
}

function updateTrayTitle() {
  if (!tray || !IS_MAC) return;
  const title = cuProgress ? ` CU ${cuProgress.turn}/${cuProgress.turnLimit}` : '';
  try {
    tray.setTitle(title, { fontType: 'monospacedDigit' });
  } catch {
    tray.setTitle(title);
  }
}

function buildTrayMenu() {
  const cfg = configStore.get();
  const running = Boolean(cuAgent && cuAgent.isRunning());
  return Menu.buildFromTemplate([
    ...(running ? [
      { label: '■ 停止 Computer Use', click: () => stopComputerUse('已从菜单栏停止。') },
      { type: 'separator' },
    ] : []),
    { label: '显示 Gemini 主界面', accelerator: cfg.toggleShortcut, registerAccelerator: false, click: () => showAndFocusWindow() },
    { type: 'separator' },
    { label: '区域截图并粘贴到 Gemini', accelerator: cfg.screenshotShortcut, registerAccelerator: false, click: () => triggerRegionScreenshotAsk() },
    { label: '发送剪贴板内容到 Gemini', accelerator: cfg.clipboardShortcut, registerAccelerator: false, click: () => triggerSendClipboardToGemini() },
    {
      label: drawerOpen ? '收起 Computer Use 面板' : '打开 Computer Use 面板',
      click: () => {
        showAndFocusWindow();
        setDrawerOpen(!drawerOpen);
      },
    },
    { type: 'separator' },
    {
      label: '窗口置顶 (Always on Top)',
      type: 'checkbox',
      checked: Boolean(mainWindow && !mainWindow.isDestroyed() && mainWindow.isAlwaysOnTop()),
      click: () => toggleAlwaysOnTop(),
    },
    { label: '偏好设置…', click: () => openSettingsWindow() },
    { type: 'separator' },
    { label: `退出 ${APP_DISPLAY_NAME}`, click: () => quitApp() },
  ]);
}

function createTray() {
  const trayIcon = nativeImage.createFromPath(path.join(__dirname, '..', '..', 'assets', 'trayTemplate.png'));
  if (IS_MAC) trayIcon.setTemplateImage(true);
  tray = new Tray(trayIcon);
  tray.setToolTip(APP_DISPLAY_NAME);
  // 不调用 setContextMenu，而是左键与右键均实时构建并弹出动态菜单（包含实时运行状态与勾选态），避免左键突兀弹出主界面
  tray.on('click', () => tray.popUpContextMenu(buildTrayMenu()));
  tray.on('right-click', () => tray.popUpContextMenu(buildTrayMenu()));
}

function setDrawerOpen(nextOpen) {
  drawerOpen = Boolean(nextOpen);
  layoutGeminiView();
  broadcastState();
}

function buildDockMenu() {
  return Menu.buildFromTemplate([
    { label: '显示 Gemini 窗口', click: () => showAndFocusWindow() },
    { label: '回到 Gemini 首页', click: () => { showAndFocusWindow(); if (geminiView) geminiView.webContents.loadURL(GEMINI_HOME_URL); } },
    { type: 'separator' },
    { label: '区域截图并提问', click: () => triggerRegionScreenshotAsk() },
    { label: '发送剪贴板到 Gemini', click: () => triggerSendClipboardToGemini() },
    {
      label: '打开 Computer Use 面板',
      click: () => {
        showAndFocusWindow();
        setDrawerOpen(true);
      },
    },
    { type: 'separator' },
    { label: '偏好设置…', click: () => openSettingsWindow() },
  ]);
}

function applyAlwaysOnTop(value) {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  mainWindow.setAlwaysOnTop(Boolean(value), 'floating');
  // 关键修复：macOS 上给 setVisibleOnAllWorkspaces 传 { visibleOnFullScreen: true } 会触发系统将应用转为
  // Accessory 模式从而在 Dock 中隐藏图标；仅使用标准跨空间开关以保证应用始终在 Dock 右侧可见。
  if (IS_MAC && typeof mainWindow.setVisibleOnAllWorkspaces === 'function') {
    mainWindow.setVisibleOnAllWorkspaces(Boolean(value));
  }
}

function toggleAlwaysOnTop() {
  if (!mainWindow || mainWindow.isDestroyed()) return false;
  const next = !mainWindow.isAlwaysOnTop();
  applyAlwaysOnTop(next);
  configStore.update({ alwaysOnTop: next });
  broadcastState();
  return next;
}

function quitApp() {
  isQuitting = true;
  app.quit();
}

function openSettingsWindow() {
  if (settingsWindow && !settingsWindow.isDestroyed()) {
    settingsWindow.show();
    settingsWindow.focus();
    return;
  }
  settingsWindow = new BrowserWindow({
    width: 540,
    height: 720,
    minWidth: 460,
    minHeight: 560,
    parent: mainWindow || undefined,
    modal: false,
    resizable: true,
    title: `${APP_DISPLAY_NAME} 偏好设置`,
    titleBarStyle: 'hiddenInset',
    trafficLightPosition: { x: 18, y: 19 },
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#18191d' : '#f6f7f9',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      // 外壳窗口体积极小，关闭后台节流避免 Option+Space 久置唤起时首帧卡顿
      backgroundThrottling: false,
    },
  });
  loadRendererPage(settingsWindow, 'settings.html');
  settingsWindow.on('closed', () => {
    settingsWindow = null;
    appearancePreview = null;
    // 若用户未保存即关闭设置窗口，恢复已保存的字号与缩放状态
    if (configStore) {
      sendGeminiPrefs();
      applyPageZoom(configStore.get().pageZoom);
    }
  });
}

const POPOVER_WIDTH = 296;
const POPOVER_HEIGHTS = {
  account: 350,
  more: 360,
  settings: 308,
  customize: 228,
};
const GEMINI_NAV_URLS = {
  'nav-gems': 'https://gemini.google.com/gems/view',
  'nav-library': 'https://gemini.google.com/mystuff',
  'nav-scheduled': 'https://gemini.google.com/scheduled',
  'nav-saved-info': 'https://gemini.google.com/saved-info',
  'nav-extensions': 'https://gemini.google.com/extensions',
  'nav-sharing': 'https://gemini.google.com/sharing',
};

/** 多显示器安全恢复主窗口坐标与尺寸：外接屏仍在时原位恢复，断开时自动回退到主屏工作区 */
function resolveInitialWindowBounds(savedBounds) {
  const wb = savedBounds && typeof savedBounds === 'object' ? savedBounds : { width: 1140, height: 780 };
  const primary = typeof screen.getPrimaryDisplay === 'function' ? screen.getPrimaryDisplay() : null;
  const primaryWork = (primary && (primary.workArea || primary.bounds)) || { x: 0, y: 0, width: 1440, height: 900 };
  const width = Math.max(720, Math.min(wb.width || 1140, primaryWork.width));
  const height = Math.max(520, Math.min(wb.height || 780, primaryWork.height));
  if (!Number.isFinite(wb.x) || !Number.isFinite(wb.y)) {
    return { width, height };
  }
  const displays = typeof screen.getAllDisplays === 'function' ? screen.getAllDisplays() : (primary ? [primary] : []);
  const visibleOnAny = displays.some((d) => {
    const wa = (d && (d.workArea || d.bounds)) || null;
    if (!wa) return false;
    const overlapW = Math.min(wb.x + width, wa.x + wa.width) - Math.max(wb.x, wa.x);
    const overlapH = Math.min(wb.y + height, wa.y + wa.height) - Math.max(wb.y, wa.y);
    return overlapW >= 120 && overlapH >= 80;
  });
  if (!visibleOnAny) {
    return { width, height };
  }
  return { x: Math.round(wb.x), y: Math.round(wb.y), width: Math.round(wb.width || width), height: Math.round(wb.height || height) };
}

function getMainWindowDisplay() {
  if (mainWindow && !mainWindow.isDestroyed()
    && typeof screen.getDisplayMatching === 'function'
    && typeof mainWindow.getBounds === 'function') {
    try {
      const matched = screen.getDisplayMatching(mainWindow.getBounds());
      if (matched) return matched;
    } catch {
      // fallback to primary display
    }
  }
  return typeof screen.getPrimaryDisplay === 'function' ? screen.getPrimaryDisplay() : null;
}

function positionPopoverForHeight(win, height) {
  if (!win || win.isDestroyed() || !mainWindow || mainWindow.isDestroyed() || !lastPopoverAnchor) return;
  const { mode, rect, zoom } = lastPopoverAnchor;
  const clampedH = Math.max(120, Math.min(680, Math.round(height)));
  const [winX, winY] = typeof mainWindow.getContentPosition === 'function'
    ? mainWindow.getContentPosition()
    : (typeof mainWindow.getPosition === 'function' ? mainWindow.getPosition() : [100, 100]);

  const display = getMainWindowDisplay();
  const work = (display && (display.workArea || display.bounds)) || { x: 0, y: 0, width: 1440, height: 900 };
  let x = Math.round(winX + rect.left * zoom);
  let y;
  if (mode === 'more' || mode === 'customize') {
    // 侧边栏中部菜单（更多 / 自定义）：紧贴按钮下方展开，底部空间不足时自动翻到上方
    y = Math.round(winY + TOOLBAR_HEIGHT + rect.bottom * zoom + 6);
    if (y + clampedH > work.y + work.height - 8) {
      y = Math.round(winY + TOOLBAR_HEIGHT + rect.top * zoom - clampedH - 6);
    }
  } else {
    // 底部账号卡片 / 设置按钮：默认在按钮上方展开，上方放不下时改在下方
    y = Math.round(winY + TOOLBAR_HEIGHT + rect.top * zoom - clampedH - 8);
    if (y < work.y + 8) {
      y = Math.round(winY + TOOLBAR_HEIGHT + rect.bottom * zoom + 8);
    }
  }
  x = Math.max(work.x + 8, Math.min(work.x + work.width - POPOVER_WIDTH - 8, x));
  y = Math.max(work.y + 8, Math.min(work.y + work.height - clampedH - 8, y));

  if (typeof win.setSize === 'function') win.setSize(POPOVER_WIDTH, clampedH, false);
  if (typeof win.setPosition === 'function') win.setPosition(x, y, false);
}

function ensureAccountPopoverWindow() {
  if (accountPopoverWindow && !accountPopoverWindow.isDestroyed()) return accountPopoverWindow;
  accountPopoverReady = false;
  pendingPopoverData = null;
  accountPopoverWindow = new BrowserWindow({
    width: POPOVER_WIDTH,
    height: POPOVER_HEIGHTS.account,
    parent: mainWindow || undefined,
    frame: false,
    transparent: true,
    resizable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    hasShadow: true,
    roundedCorners: true,
    backgroundColor: '#00000000',
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: false,
    },
  });
  const wc = accountPopoverWindow.webContents;
  loadRendererPage(accountPopoverWindow, 'account-popover.html');
  const flushPopoverData = () => {
    accountPopoverReady = true;
    if (pendingPopoverData && accountPopoverWindow && !accountPopoverWindow.isDestroyed()) {
      const queued = pendingPopoverData;
      pendingPopoverData = null;
      accountPopoverWindow.webContents.send('account:data', queued);
    }
  };
  if (wc && typeof wc.once === 'function') {
    wc.once('did-finish-load', flushPopoverData);
  }
  if (!wc || typeof wc.isLoading !== 'function' || !wc.isLoading()) {
    accountPopoverReady = true;
  }
  accountPopoverWindow.on('blur', () => {
    if (accountPopoverWindow && !accountPopoverWindow.isDestroyed()) accountPopoverWindow.hide();
  });
  accountPopoverWindow.on('closed', () => {
    accountPopoverWindow = null;
    accountPopoverReady = false;
    pendingPopoverData = null;
  });
  return accountPopoverWindow;
}

function showAccountPopover(payload) {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  const win = ensureAccountPopoverWindow();
  const mode = payload && POPOVER_HEIGHTS[payload.mode] ? payload.mode : 'account';
  const height = POPOVER_HEIGHTS[mode];
  const zoom = geminiView && !geminiView.webContents.isDestroyed() ? geminiView.webContents.getZoomFactor() : 1;
  const rect = (payload && payload.anchorRect) || { left: 16, top: 600, right: 200, bottom: 640 };

  lastPopoverAnchor = { mode, rect, zoom };
  positionPopoverForHeight(win, height);

  const data = {
    mode,
    profile: payload && payload.profile ? payload.profile : {},
    triggerLabel: payload && payload.triggerLabel ? String(payload.triggerLabel) : '',
    theme: configStore ? configStore.get().theme : 'system',
    dark: pageTheme ? Boolean(pageTheme.dark) : nativeTheme.shouldUseDarkColors,
  };
  const loadingNow = Boolean(win.webContents && typeof win.webContents.isLoading === 'function' && win.webContents.isLoading());
  if (!accountPopoverReady || loadingNow) {
    pendingPopoverData = data;
  } else {
    win.webContents.send('account:data', data);
  }
  win.show();
  win.focus();
}

function showMessageBox(options) {
  return mainWindow && !mainWindow.isDestroyed()
    ? dialog.showMessageBox(mainWindow, options)
    : dialog.showMessageBox(options);
}

async function clearGoogleSession() {
  const { response } = await showMessageBox({
    type: 'warning',
    buttons: ['清除并重新登录', '取消'],
    defaultId: 1,
    cancelId: 1,
    message: '清除 Google 登录数据？',
    detail: '会退出内置 Gemini 网页版中的 Google 账号，并清除其 Cookie 与缓存。Google 拒绝登录后，建议清除一次再重试。',
  });
  if (response !== 0) return false;
  const ses = getGeminiSession();
  await ses.clearStorageData();
  await ses.clearCache();
  if (geminiView) geminiView.webContents.loadURL(GEMINI_HOME_URL);
  sendToast('已清除 Google 登录数据', 'success');
  return true;
}

function notifySigninRejected() {
  const now = Date.now();
  if (now - lastRejectNoticeAt < 15000) return;
  lastRejectNoticeAt = now;
  const cfg = configStore.get();
  const native = cfg.loginMode !== 'firefox';
  showMessageBox({
    type: 'warning',
    buttons: native ? ['切换到兼容登录模式并重试', '关闭'] : ['切回标准登录模式', '关闭'],
    defaultId: 0,
    cancelId: 1,
    message: 'Google 拒绝了这次登录（「此浏览器或应用可能不安全」）',
    detail: native
      ? '可尝试「兼容登录模式」：在独立窗口里以 Firefox 身份完成登录。若仍失败，请用最新版 Electron 重新打包（见 README），旧内核也会被 Google 判为不安全。'
      : `兼容模式也被拒绝。建议切回标准模式，清除登录数据，并用最新版 Electron 重新打包（当前内核 Chromium ${process.versions.chrome}）。`,
  }).then(({ response }) => {
    if (response !== 0) return;
    configStore.update({ loginMode: native ? 'firefox' : 'native' });
    if (loginWindow && !loginWindow.isDestroyed()) loginWindow.close();
    if (geminiView) geminiView.webContents.loadURL(GEMINI_HOME_URL);
    broadcastState();
    sendToast(native ? '已切换到兼容登录模式，请重新点击「登录」' : '已切回标准登录模式', 'success');
  }).catch(() => {});
}

/**
 * 兼容登录模式：在独立窗口里以 Firefox UA（且不带 Chromium client hints）完成 Google 登录。
 * 与主窗口共用 persist:gemini 会话，登录 Cookie 写入后关闭窗口并把主视图带到 continue 地址。
 */
function openCompatLoginWindow(url) {
  const ua = identity.buildFirefoxUserAgent();
  if (loginWindow && !loginWindow.isDestroyed()) {
    loginWindow.loadURL(url, { userAgent: ua });
    loginWindow.show();
    loginWindow.focus();
    return;
  }
  loginWindow = new BrowserWindow({
    width: 500,
    height: 720,
    title: '登录 Google（兼容模式）',
    parent: mainWindow || undefined,
    autoHideMenuBar: true,
    backgroundColor: '#ffffff',
    webPreferences: {
      partition: GEMINI_PARTITION,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  const wc = loginWindow.webContents;
  wc.setUserAgent(ua);
  let completed = false;
  const finishIfDone = (target, event) => {
    if (completed || !identity.isGeminiUrl(target)) return;
    completed = true;
    if (event && typeof event.preventDefault === 'function') event.preventDefault();
    setImmediate(() => {
      if (loginWindow && !loginWindow.isDestroyed()) loginWindow.close();
    });
    if (geminiView) geminiView.webContents.loadURL(target);
    showAndFocusWindow();
    sendToast('登录完成，正在载入 Gemini…', 'success');
  };
  wc.on('will-navigate', (e, u, inPlace, isMain) => {
    const n = navInfo(e, u, inPlace, isMain);
    if (n.isMainFrame) finishIfDone(n.url, e);
  });
  wc.on('will-redirect', (e, u, inPlace, isMain) => {
    const n = navInfo(e, u, inPlace, isMain);
    if (n.isMainFrame) finishIfDone(n.url, e);
  });
  wc.on('did-navigate', (_e, u) => {
    if (identity.isSigninRejectedUrl(u)) notifySigninRejected();
    finishIfDone(u);
  });
  wc.setWindowOpenHandler(({ url: target }) => {
    if (identity.isGoogleAuthOrAppUrl(target)) return { action: 'allow' };
    openExternalSafe(target);
    return { action: 'deny' };
  });
  loginWindow.on('closed', () => {
    loginWindow = null;
  });
  loginWindow.loadURL(url, { userAgent: ua });
}

function setupGeminiSession() {
  const ses = getGeminiSession();

  // 关键修复：不再覆盖 User-Agent。
  // 伪装成 Chrome 但 client hints 只有 Chromium（或被 Electron 丢弃），会被 Google 判定为不安全的浏览器。

  ses.setPermissionRequestHandler((wc, permission, callback, details) => {
    if (!SENSITIVE_PERMISSIONS.has(permission)) {
      callback(true);
      return;
    }
    const origin = (details && (details.requestingUrl || details.securityOrigin))
      || (wc && !wc.isDestroyed() ? wc.getURL() : '');
    callback(identity.isGeminiOrigin(origin) && GEMINI_PERMISSIONS.has(permission));
  });

  // 仅对兼容登录窗口发往 accounts.google.com 的请求改写 UA、去掉 client hints
  ses.webRequest.onBeforeSendHeaders(
    { urls: ['https://accounts.google.com/*', 'https://accounts.youtube.com/*'] },
    (details, callback) => {
      if (loginWindow && !loginWindow.isDestroyed() && details.webContentsId === loginWindow.webContents.id) {
        const headers = identity.stripClientHintHeaders(details.requestHeaders);
        callback({ requestHeaders: identity.withUserAgentHeader(headers, loginWindow.webContents.getUserAgent()) });
        return;
      }
      callback({ requestHeaders: details.requestHeaders });
    },
  );
}

function attachChildWindowGuards(child, initialUrl) {
  const wc = child.webContents;
  wc.on('did-navigate', (_e, u) => {
    if (identity.isSigninRejectedUrl(u)) notifySigninRejected();
  });
  // 只约束以 about:blank 打开的弹窗；正常的 Google 登录弹窗允许其内部自由跳转
  if (initialUrl && initialUrl !== 'about:blank') return;
  const guard = (e, u, inPlace, isMain) => {
    const n = navInfo(e, u, inPlace, isMain);
    if (!n.isMainFrame || identity.isGoogleAuthOrAppUrl(n.url)) return;
    if (configStore.get().loginMode === 'firefox' && identity.isSigninUrl(n.url)) return;
    // about:blank 弹窗随后跳去外部站点：交给系统浏览器打开
    e.preventDefault();
    openExternalSafe(n.url);
    if (!wc.getURL() || wc.getURL() === 'about:blank') child.close();
  };
  wc.on('will-navigate', guard);
  wc.on('will-redirect', guard);
}

function setTheme(theme) {
  const next = configStore.update({ theme });
  applyTheme(next);
  createAppMenu();
  broadcastState();
}

function createAppMenu() {
  const cfg = configStore.get();
  const geminiWc = () => (geminiView && !geminiView.webContents.isDestroyed() ? geminiView.webContents : null);
  const template = [
    {
      label: app.name,
      submenu: [
        { role: 'about', label: `关于 ${APP_DISPLAY_NAME}` },
        { type: 'separator' },
        { label: '偏好设置…', accelerator: 'CommandOrControl+,', click: () => openSettingsWindow() },
        { type: 'separator' },
        { role: 'hide', label: `隐藏 ${APP_DISPLAY_NAME}` },
        { role: 'hideOthers', label: '隐藏其他' },
        { role: 'unhide', label: '显示全部' },
        { type: 'separator' },
        { label: `退出 ${APP_DISPLAY_NAME}`, accelerator: 'CommandOrControl+Q', click: () => quitApp() },
      ],
    },
    {
      label: '编辑',
      submenu: [
        { role: 'undo', label: '撤销' },
        { role: 'redo', label: '重做' },
        { type: 'separator' },
        { role: 'cut', label: '剪切' },
        { role: 'copy', label: '拷贝' },
        { role: 'paste', label: '粘贴' },
        { role: 'pasteAndMatchStyle', label: '粘贴并匹配样式' },
        { role: 'delete', label: '删除' },
        { role: 'selectAll', label: '全选' },
        { type: 'separator' },
        {
          label: '在对话中查找…',
          accelerator: 'CommandOrControl+F',
          click: () => {
            showAndFocusWindow();
            if (mainWindow && !mainWindow.isDestroyed()) {
              mainWindow.webContents.send('app:find-toggle', { open: true });
            }
          },
        },
      ],
    },
    {
      label: '历史',
      submenu: [
        {
          label: '后退',
          accelerator: 'CommandOrControl+[',
          click: () => {
            const wc = geminiWc();
            if (wc && wc.navigationHistory && typeof wc.navigationHistory.canGoBack === 'function') {
              if (wc.navigationHistory.canGoBack()) wc.navigationHistory.goBack();
            } else if (wc && typeof wc.canGoBack === 'function' && wc.canGoBack()) {
              wc.goBack();
            }
          },
        },
        {
          label: '前进',
          accelerator: 'CommandOrControl+]',
          click: () => {
            const wc = geminiWc();
            if (wc && wc.navigationHistory && typeof wc.navigationHistory.canGoForward === 'function') {
              if (wc.navigationHistory.canGoForward()) wc.navigationHistory.goForward();
            } else if (wc && typeof wc.canGoForward === 'function' && wc.canGoForward()) {
              wc.goForward();
            }
          },
        },
        { type: 'separator' },
        { label: '回到 Gemini 首页', accelerator: 'CommandOrControl+Shift+H', click: () => geminiWc() && geminiWc().loadURL(GEMINI_HOME_URL) },
      ],
    },
    {
      label: '功能',
      submenu: [
        // 全局快捷键已由 globalShortcut 注册，这里只做显示（registerAccelerator: false），
        // 不再硬编码 ⌘⇧V（会拦截「粘贴并匹配样式」）且与设置保持一致
        { label: '区域截图并粘贴到 Gemini', accelerator: cfg.screenshotShortcut, registerAccelerator: false, click: () => triggerRegionScreenshotAsk() },
        { label: '发送剪贴板到 Gemini', accelerator: cfg.clipboardShortcut, registerAccelerator: false, click: () => triggerSendClipboardToGemini() },
        { label: '切换 Computer Use 侧边栏', accelerator: 'CommandOrControl+Shift+U', click: () => setDrawerOpen(!drawerOpen) },
        { label: '停止 Computer Use', accelerator: cfg.stopComputerUseShortcut, registerAccelerator: false, click: () => stopComputerUse('已从菜单停止。') },
        { label: '切换窗口置顶', accelerator: 'CommandOrControl+Shift+T', click: () => toggleAlwaysOnTop() },
        { type: 'separator' },
        { label: '刷新 Gemini 页面', accelerator: 'CommandOrControl+R', click: () => geminiWc() && geminiWc().reload() },
        { label: '清除 Google 登录数据…', click: () => clearGoogleSession().catch(() => {}) },
      ],
    },
    {
      label: '显示',
      submenu: [
        { label: '放大页面', accelerator: 'CommandOrControl+=', click: () => stepPageZoom(0.1) },
        { label: '缩小页面', accelerator: 'CommandOrControl+-', click: () => stepPageZoom(-0.1) },
        { label: '实际大小', accelerator: 'CommandOrControl+0', click: () => stepPageZoom(0) },
        { type: 'separator' },
        {
          label: '外观',
          submenu: [
            { label: '跟随系统', type: 'radio', checked: cfg.theme === 'system', click: () => setTheme('system') },
            { label: '浅色', type: 'radio', checked: cfg.theme === 'light', click: () => setTheme('light') },
            { label: '深色', type: 'radio', checked: cfg.theme === 'dark', click: () => setTheme('dark') },
          ],
        },
        { type: 'separator' },
        { label: 'Gemini 页面开发者工具', accelerator: 'Alt+CommandOrControl+I', click: () => geminiWc() && geminiWc().toggleDevTools() },
      ],
    },
    {
      label: '窗口',
      submenu: [
        { role: 'minimize', label: '最小化' },
        { role: 'zoom', label: '缩放' },
        { role: 'close', label: '关闭窗口' },
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

function createMainWindow() {
  const cfg = configStore.get();
  const initialBounds = resolveInitialWindowBounds(cfg.windowBounds);

  mainWindow = new BrowserWindow({
    ...(Number.isFinite(initialBounds.x) && Number.isFinite(initialBounds.y)
      ? { x: initialBounds.x, y: initialBounds.y }
      : {}),
    width: initialBounds.width,
    height: initialBounds.height,
    minWidth: 720,
    minHeight: 520,
    title: APP_DISPLAY_NAME,
    titleBarStyle: IS_MAC ? 'hiddenInset' : 'default',
    trafficLightPosition: { x: 18, y: 19 },
    backgroundColor: windowBackground(),
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      // 外壳窗口体积极小，关闭后台节流避免 Option+Space 久置唤起时首帧卡顿
      backgroundThrottling: false,
    },
  });
  if (cfg.alwaysOnTop) applyAlwaysOnTop(true);
  loadRendererPage(mainWindow, 'shell.html');

  geminiView = new WebContentsView({
    webPreferences: {
      partition: GEMINI_PARTITION,
      // 隔离世界里的采样脚本：同步页面配色、统一侧边栏字号；不向网页暴露任何接口
      preload: path.join(__dirname, 'gemini-preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: true,
      // 可选「后台不休眠」开关：默认允许节流以兼顾笔记本续航，开启后关闭后台节流提升久置唤起速度
      backgroundThrottling: !cfg.keepAliveInBackground,
    },
  });
  mainWindow.contentView.addChildView(geminiView);
  layoutGeminiView();
  applyBackgroundThrottling(cfg.keepAliveInBackground);

  const wc = geminiView.webContents;

  wc.setWindowOpenHandler(({ url }) => {
    if (configStore.get().loginMode === 'firefox' && identity.isSigninUrl(url)) {
      openCompatLoginWindow(url);
      return { action: 'deny' };
    }
    if (identity.isGoogleAuthOrAppUrl(url) || url === 'about:blank') {
      return {
        action: 'allow',
        overrideBrowserWindowOptions: {
          width: 560,
          height: 720,
          autoHideMenuBar: true,
          webPreferences: { partition: GEMINI_PARTITION, contextIsolation: true, nodeIntegration: false, sandbox: true },
        },
      };
    }
    openExternalSafe(url);
    return { action: 'deny' };
  });
  wc.on('did-create-window', (child, details) => attachChildWindowGuards(child, details && details.url));

  // 兼容登录模式：主视图要跳转到 Google 登录页时，改在独立登录窗口完成
  const handoffToCompatLogin = (e, u, inPlace, isMain) => {
    const n = navInfo(e, u, inPlace, isMain);
    if (!n.isMainFrame || configStore.get().loginMode !== 'firefox' || !identity.isSigninUrl(n.url)) return;
    // Google 的静默会话检查（passive=…）不是交互式登录，留在主视图里完成
    if (identity.isPassiveSigninCheck(n.url)) return;
    e.preventDefault();
    openCompatLoginWindow(n.url);
  };
  wc.on('will-navigate', handoffToCompatLogin);
  wc.on('will-redirect', handoffToCompatLogin);

  wc.on('did-navigate', (_e, url) => {
    if (identity.isSigninRejectedUrl(url)) notifySigninRejected();
    if (!identity.isGeminiUrl(url) && pageTheme) {
      // 离开 Gemini（如登录页）时改用主题默认色，回来后会重新采样
      pageTheme = null;
      refreshWindowBackgrounds();
      if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('app:page-theme', null);
    }
    broadcastState();
  });
  wc.on('did-navigate-in-page', () => {
    broadcastState();
    if (!wc.isDestroyed()) wc.send('gemini:route-changed');
  });
  wc.on('dom-ready', () => sendGeminiPrefs());
  wc.on('did-finish-load', () => {
    applyPageZoom(configStore.get().pageZoom);
    broadcastState();
  });

  wc.on('did-fail-load', (_event, errorCode, errorDesc, validatedURL, isMainFrame) => {
    if (!isMainFrame || errorCode === -3) return; // 子框架失败 / 主动中止 不提示
    sendToast(`页面加载失败 (${errorCode}): ${errorDesc} — 可在「设置」中检查代理后刷新`, 'error');
  });

  wc.on('render-process-gone', (_e, details) => {
    if (details && details.reason === 'clean-exit') return;
    sendToast('Gemini 页面进程异常退出，正在重新载入…', 'warn');
    setTimeout(() => {
      if (geminiView && !geminiView.webContents.isDestroyed()) geminiView.webContents.reload();
    }, 1000);
  });

  wc.on('found-in-page', (_e, result) => {
    if (mainWindow && !mainWindow.isDestroyed() && result) {
      mainWindow.webContents.send('app:find-result', {
        activeMatchOrdinal: result.activeMatchOrdinal || 0,
        matches: result.matches || 0,
        finalUpdate: Boolean(result.finalUpdate),
      });
    }
  });

  wc.loadURL(GEMINI_HOME_URL);

  const scheduleSaveWindowBounds = () => {
    if (!mainWindow || mainWindow.isDestroyed() || mainWindow.isMinimized() || mainWindow.isFullScreen()) return;
    clearTimeout(resizeSaveTimer);
    resizeSaveTimer = setTimeout(() => {
      resizeSaveTimer = null;
      if (!mainWindow || mainWindow.isDestroyed() || mainWindow.isMinimized() || mainWindow.isFullScreen()) return;
      const b = typeof mainWindow.getBounds === 'function'
        ? mainWindow.getBounds()
        : (() => {
          const [width, height] = mainWindow.getSize();
          return { width, height };
        })();
      configStore.update({ windowBounds: b }, { deferSave: true });
    }, 300);
  };

  mainWindow.on('resize', () => {
    layoutGeminiView();
    scheduleSaveWindowBounds();
  });
  mainWindow.on('move', () => scheduleSaveWindowBounds());
  // macOS 触控板双指左右滑手势支持前进 / 后退
  mainWindow.on('swipe', (_e, direction) => {
    if (!geminiView || geminiView.webContents.isDestroyed()) return;
    const gwc = geminiView.webContents;
    if (direction === 'left') {
      if (gwc.navigationHistory && typeof gwc.navigationHistory.canGoBack === 'function' && gwc.navigationHistory.canGoBack()) {
        gwc.navigationHistory.goBack();
      } else if (typeof gwc.canGoBack === 'function' && gwc.canGoBack()) {
        gwc.goBack();
      }
    } else if (direction === 'right') {
      if (gwc.navigationHistory && typeof gwc.navigationHistory.canGoForward === 'function' && gwc.navigationHistory.canGoForward()) {
        gwc.navigationHistory.goForward();
      } else if (typeof gwc.canGoForward === 'function' && gwc.canGoForward()) {
        gwc.goForward();
      }
    }
  });

  mainWindow.on('close', (event) => {
    if (!isQuitting && IS_MAC) {
      event.preventDefault();
      mainWindow.hide();
    }
  });

  mainWindow.once('ready-to-show', () => {
    mainWindow.show();
    broadcastState();
    // 后台预热本地账号弹窗，确保首次点击头像 0ms 秒开
    setTimeout(() => {
      if (mainWindow && !mainWindow.isDestroyed()) ensureAccountPopoverWindow();
    }, 800);
  });
}

function checkMacOSPermissions() {
  if (!IS_MAC) {
    return { platform: process.platform, accessibility: false, screenRecording: 'unsupported' };
  }
  let accessibility = false;
  let screenRecording = 'unknown';
  try {
    accessibility = systemPreferences.isTrustedAccessibilityClient(false);
  } catch {
    accessibility = false;
  }
  try {
    screenRecording = systemPreferences.getMediaAccessStatus('screen');
  } catch {
    screenRecording = 'unknown';
  }
  return { platform: 'darwin', accessibility, screenRecording };
}

function assertComputerUsePermissions() {
  if (!IS_MAC) throw new Error('Desktop Computer Use 仅支持 macOS。');
  const p = checkMacOSPermissions();
  const missing = [];
  // 没有辅助功能权限时 CGEventPost 会被系统静默丢弃，模型会以为点击成功
  if (!p.accessibility) missing.push('辅助功能');
  // 没有屏幕录制权限时截图只剩桌面壁纸，模型等于失明
  if (p.screenRecording !== 'granted') missing.push('屏幕录制');
  if (missing.length) {
    throw new Error(`缺少 macOS 权限：${missing.join('、')}。请点击「去授权」勾选「${APP_DISPLAY_NAME}」后完全退出（⌘Q）重开；若已勾选仍提示未授权/已拒绝，请点「修复权限」清除旧授权缓存后重选。`);
  }
}

function runCmdQuiet(cmd, args, timeout = 15000) {
  return new Promise((resolve) => {
    execFile(cmd, args, { timeout }, (error, stdout, stderr) => {
      resolve({ ok: !error, stdout: String(stdout || ''), stderr: String(stderr || '') });
    });
  });
}

/**
 * 重置 macOS TCC 权限缓存：
 * 本包已采用固定自签名证书 + Hardened Runtime 签名，不在运行期间篡改自身 bundle；
 * 仅清除旧版本残留的失效 TCC 记录（tccutil reset，无需管理员密码），打开系统设置并引导重启后重新勾选。
 */
async function repairMacOSPermissions() {
  if (!IS_MAC) return { ok: false, reason: 'unsupported' };
  const { response } = await showMessageBox({
    type: 'info',
    buttons: ['清除旧授权缓存并打开设置', '取消'],
    defaultId: 0,
    cancelId: 1,
    message: '重置 macOS 隐私权限缓存？',
    detail: '从旧版本升级时，macOS 可能保留失效的授权记录，导致系统设置里已勾选但仍显示「未授权 / 已拒绝」。\n\n点击继续将清除旧授权缓存（无需密码）并打开系统隐私设置。请在「辅助功能」和「屏幕录制」中重新勾选 Gemini，然后完全退出（⌘Q）并重新打开应用。',
  });
  if (response !== 0) return { ok: false, cancelled: true };

  await runCmdQuiet('/usr/bin/tccutil', ['reset', 'Accessibility', APP_BUNDLE_ID]);
  await runCmdQuiet('/usr/bin/tccutil', ['reset', 'ScreenCapture', APP_BUNDLE_ID]);

  shell.openExternal('x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility').catch(() => {});
  sendToast('已重置旧授权缓存，请在系统设置勾选「辅助功能 / 屏幕录制」后退出重开 Gemini', 'info');
  return { ok: true };
}

function computerUseOptions(extra = {}) {
  const cfg = configStore.get();
  if (!cfg.apiKey) {
    openSettingsWindow();
    if (configStore.isApiKeyLocked()) {
      throw new Error('macOS 钥匙串未授权，已保存的 API Key 暂不可用；请重启并在钥匙串弹窗点「始终允许」，或重新填写');
    }
    throw new Error('请先在设置中填写 Gemini API Key');
  }
  return {
    apiKey: cfg.apiKey,
    model: cfg.model,
    maxTurns: cfg.maxTurns,
    stepConfirm: cfg.stepConfirm,
    hideDuringAction: cfg.hideDuringAction,
    promptInjectionDetection: cfg.promptInjectionDetection,
    ...extra,
  };
}

/** IPC 只接受受信任的本地界面（gemini-ui://app/）调用；Gemini 网页与任意外部 file:// 均无法调用 */
function handle(channel, fn) {
  ipcMain.handle(channel, (event, ...args) => {
    const url = event.senderFrame ? event.senderFrame.url : '';
    const allowed = uiProtocolRegistered
      ? url.startsWith(`${UI_ORIGIN}/`)
      : url.startsWith('file://');
    if (!url || !allowed) {
      throw new Error(`拒绝来自 ${url || '未知页面'} 的调用`);
    }
    return fn(event, ...args);
  });
}

function setupIpcHandlers() {
  // 只接受来自 Gemini 视图 preload 的配色采样（保留精确浮点色界坐标，由主进程按实际 zoom 统一取整后双向同步）
  ipcMain.on('gemini:page-theme', (event, data) => {
    if (!geminiView || event.sender !== geminiView.webContents) return;
    if (!data || !PAGE_COLOR_RE.test(data.main) || !PAGE_COLOR_RE.test(data.side)) return;
    const sideWidth = Number(data.sideWidth);
    pageTheme = {
      main: data.main,
      side: data.side,
      sideWidth: Number.isFinite(sideWidth) ? Math.max(0, Math.min(2000, sideWidth)) : 0,
      dark: Boolean(data.dark),
    };
    refreshWindowBackgrounds();
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('app:page-theme', pageThemeForShell());
    syncDividerToGemini();
  });

  // 首帧渲染前同步拉取外观偏好（缩放、字号、去下载应用等），避免页面首帧先闪原样式再跳变
  ipcMain.on('gemini:get-initial-prefs', (event) => {
    if (!geminiView || event.sender !== geminiView.webContents || !configStore) {
      event.returnValue = null;
      return;
    }
    event.returnValue = buildGeminiPrefsPayload(appearancePreview);
  });

  ipcMain.on('gemini:go-home', (event) => {
    if (!geminiView || event.sender !== geminiView.webContents) return;
    geminiView.webContents.loadURL(GEMINI_HOME_URL);
  });

  ipcMain.on('gemini:open-search-fallback', (event) => {
    if (!geminiView || event.sender !== geminiView.webContents) return;
    if (!geminiView.webContents.isDestroyed()) {
      geminiView.webContents.loadURL(GEMINI_SEARCH_URL);
      geminiView.webContents.focus();
    }
  });

  ipcMain.on('gemini:save-sidebar-width', (event, width) => {
    if (!geminiView || event.sender !== geminiView.webContents || !configStore) return;
    const normalized = width === null || width === undefined ? null : Number(width);
    if (normalized !== null && !Number.isFinite(normalized)) return;
    configStore.update({ sidebarWidth: normalized }, { deferSave: true });
  });

  ipcMain.on('gemini:save-archived-conversations', (event, payload) => {
    if (!geminiView || event.sender !== geminiView.webContents || !configStore) return;
    if (Array.isArray(payload)) {
      configStore.update({ archivedConversations: payload });
      return;
    }
    if (payload && typeof payload === 'object' && Array.isArray(payload.ids)) {
      const patch = { archivedConversations: payload.ids };
      const hashMap = payload.titleHashes || payload.titles;
      if (hashMap && typeof hashMap === 'object' && !Array.isArray(hashMap)) {
        patch.archivedConversationTitleHashes = hashMap;
      }
      configStore.update(patch);
    }
  });

  ipcMain.on('gemini:save-archived-titles', (event, hashesOrTitles) => {
    if (!geminiView || event.sender !== geminiView.webContents || !configStore) return;
    if (!hashesOrTitles || typeof hashesOrTitles !== 'object' || Array.isArray(hashesOrTitles)) return;
    const prev = configStore.get().archivedConversationTitleHashes || {};
    configStore.update({ archivedConversationTitleHashes: { ...prev, ...hashesOrTitles } }, { deferSave: true });
  });

  ipcMain.on('gemini:save-show-archived', (event, show) => {
    if (!geminiView || event.sender !== geminiView.webContents || !configStore) return;
    configStore.update({ showArchivedConversations: Boolean(show) });
  });

  ipcMain.on('gemini:toast', (event, payload) => {
    if (!geminiView || event.sender !== geminiView.webContents) return;
    if (!payload || typeof payload.message !== 'string') return;
    const msg = payload.message.trim().slice(0, 120);
    const level = ['info', 'success', 'warn', 'error'].includes(payload.level) ? payload.level : 'info';
    if (msg) sendToast(msg, level);
  });

  ipcMain.on('gemini:preload-error', (event, payload) => {
    if (!geminiView || event.sender !== geminiView.webContents) return;
    if (!payload || typeof payload !== 'object') return;
    const key = String(payload.key || 'unknown').slice(0, 48);
    const msg = String(payload.message || '').slice(0, 240);
    const count = Number(payload.count) || 1;
    console.warn(`[gemini-preload] ${key} 异常 (第 ${count} 次): ${msg}`);
  });

  ipcMain.on('gemini:open-account-popover', (event, payload) => {
    if (!geminiView || event.sender !== geminiView.webContents) return;
    if (!configStore || configStore.get().nativeAccountPopover === false) return;
    showAccountPopover(payload);
  });

  handle('web:reload', () => {
    if (geminiView && !geminiView.webContents.isDestroyed()) geminiView.webContents.reload();
  });
  handle('web:home', () => {
    if (geminiView && !geminiView.webContents.isDestroyed()) {
      geminiView.webContents.loadURL(GEMINI_HOME_URL);
      geminiView.webContents.focus();
      broadcastState();
    }
  });
  handle('web:back', () => {
    if (!geminiView || geminiView.webContents.isDestroyed()) return false;
    const wc = geminiView.webContents;
    let moved = false;
    if (wc.navigationHistory && typeof wc.navigationHistory.canGoBack === 'function') {
      if (wc.navigationHistory.canGoBack()) {
        wc.navigationHistory.goBack();
        moved = true;
      }
    } else if (typeof wc.canGoBack === 'function' && wc.canGoBack()) {
      wc.goBack();
      moved = true;
    }
    if (moved) {
      wc.focus();
      broadcastState();
    }
    return moved;
  });
  handle('web:forward', () => {
    if (!geminiView || geminiView.webContents.isDestroyed()) return false;
    const wc = geminiView.webContents;
    let moved = false;
    if (wc.navigationHistory && typeof wc.navigationHistory.canGoForward === 'function') {
      if (wc.navigationHistory.canGoForward()) {
        wc.navigationHistory.goForward();
        moved = true;
      }
    } else if (typeof wc.canGoForward === 'function' && wc.canGoForward()) {
      wc.goForward();
      moved = true;
    }
    if (moved) {
      wc.focus();
      broadcastState();
    }
    return moved;
  });
  handle('web:toggle-sidebar', () => {
    if (!geminiView || geminiView.webContents.isDestroyed()) return false;
    geminiView.webContents.send('gemini:toggle-sidebar');
    geminiView.webContents.focus();
    return true;
  });
  handle('web:open-search', () => {
    if (!geminiView || geminiView.webContents.isDestroyed()) return false;
    geminiView.webContents.focus();
    geminiView.webContents.send('gemini:open-search');
    return true;
  });
  handle('web:find-in-page', (_e, text, options = {}) => {
    if (!geminiView || geminiView.webContents.isDestroyed()) return { ok: false };
    const q = typeof text === 'string' ? text : '';
    if (!q) {
      if (typeof geminiView.webContents.stopFindInPage === 'function') {
        geminiView.webContents.stopFindInPage('clearSelection');
      }
      return { ok: true, cleared: true };
    }
    if (typeof geminiView.webContents.findInPage === 'function') {
      const requestId = geminiView.webContents.findInPage(q, {
        forward: options.forward !== false,
        findNext: Boolean(options.findNext),
        matchCase: Boolean(options.matchCase),
      });
      return { ok: true, requestId };
    }
    return { ok: false };
  });
  handle('web:stop-find-in-page', () => {
    if (geminiView && !geminiView.webContents.isDestroyed() && typeof geminiView.webContents.stopFindInPage === 'function') {
      geminiView.webContents.stopFindInPage('clearSelection');
    }
    return { ok: true };
  });
  handle('window:toggle-always-on-top', () => toggleAlwaysOnTop());
  handle('window:toggle-drawer', (_e, open) => {
    setDrawerOpen(typeof open === 'boolean' ? open : !drawerOpen);
    return drawerOpen;
  });
  handle('window:open-settings', () => openSettingsWindow());
  handle('window:close-settings', () => {
    if (settingsWindow && !settingsWindow.isDestroyed()) settingsWindow.close();
  });
  handle('app:get-state', () => buildState());
  handle('app:clear-google-session', () => clearGoogleSession());
  handle('app:set-theme', (_e, theme) => {
    setTheme(theme);
    return configStore.get().theme;
  });

  // 设置页滑块拖动实时预览（不频繁写盘，累积未保存的外观预览状态，关闭未保存时自动还原）
  handle('app:preview-appearance', (_e, patch) => {
    if (!patch || typeof patch !== 'object') return { ok: false };
    const prefOverride = {};
    if (patch.sidebarFont !== undefined) prefOverride.sidebarFont = patch.sidebarFont;
    if (patch.sidebarFontSize !== undefined) {
      const sz = Number(patch.sidebarFontSize);
      if (Number.isFinite(sz)) prefOverride.sidebarFontSize = Math.round(Math.max(10, Math.min(24, sz)) * 2) / 2;
    }
    if (patch.sidebarSelectedBold !== undefined) prefOverride.sidebarSelectedBold = Boolean(patch.sidebarSelectedBold);
    if (patch.antigravityFont !== undefined) prefOverride.antigravityFont = Boolean(patch.antigravityFont);
    if (patch.hideDownloadAppPromo !== undefined) prefOverride.hideDownloadAppPromo = Boolean(patch.hideDownloadAppPromo);
    if (patch.pageZoom !== undefined) {
      const z = Number(patch.pageZoom);
      if (Number.isFinite(z)) prefOverride.pageZoom = Math.round(Math.max(0.5, Math.min(2.0, z)) * 100) / 100;
    }
    if (Object.keys(prefOverride).length) {
      appearancePreview = { ...(appearancePreview || {}), ...prefOverride };
      sendGeminiPrefs(appearancePreview);
    }
    return { ok: true };
  });

  // 设置页外观类选项即时生效并自动落盘（滑块拖动时 deferSave 防抖写盘，不干扰代理与快捷键）
  handle('app:save-appearance', (_e, patch, options = {}) => {
    if (!patch || typeof patch !== 'object') return { ok: false };
    const allowed = {};
    for (const key of ['theme', 'sidebarFont', 'sidebarFontSize', 'sidebarSelectedBold', 'antigravityFont', 'hideDownloadAppPromo', 'nativeAccountPopover', 'keepAliveInBackground', 'pageZoom']) {
      if (Object.prototype.hasOwnProperty.call(patch, key)) allowed[key] = patch[key];
    }
    if (!Object.keys(allowed).length) return { ok: false };
    appearancePreview = null;
    const next = configStore.update(allowed, { deferSave: Boolean(options && options.deferSave) });
    if (Object.prototype.hasOwnProperty.call(allowed, 'theme')) {
      applyTheme(next);
      createAppMenu();
    }
    if (Object.prototype.hasOwnProperty.call(allowed, 'keepAliveInBackground')) {
      applyBackgroundThrottling(next.keepAliveInBackground);
    }
    sendGeminiPrefs();
    if (Object.prototype.hasOwnProperty.call(allowed, 'pageZoom')) {
      applyPageZoom(next.pageZoom);
    }
    broadcastState();
    return { ok: true, config: next };
  });

  handle('account:resize', (_e, height) => {
    const h = Number(height);
    if (!Number.isFinite(h) || h < 80 || h > 800) return { ok: false };
    if (accountPopoverWindow && !accountPopoverWindow.isDestroyed()) {
      positionPopoverForHeight(accountPopoverWindow, h);
    }
    return { ok: true };
  });

  handle('account:action', (_e, action) => {
    if (accountPopoverWindow && !accountPopoverWindow.isDestroyed()) accountPopoverWindow.hide();
    if (GEMINI_NAV_URLS[action]) {
      showAndFocusWindow();
      if (geminiView && !geminiView.webContents.isDestroyed()) {
        geminiView.webContents.loadURL(GEMINI_NAV_URLS[action]);
      }
    } else if (action === 'open-settings') {
      openSettingsWindow();
    } else if (action === 'open-cu') {
      showAndFocusWindow();
      setDrawerOpen(true);
    } else if (action === 'manage-google') {
      openExternalSafe('https://myaccount.google.com/');
    } else if (action === 'open-activity') {
      openExternalSafe('https://myactivity.google.com/product/gemini');
    } else if (action === 'open-help') {
      openExternalSafe('https://support.google.com/gemini');
    } else if (action === 'open-feedback') {
      openExternalSafe('https://support.google.com/gemini/answer/13275746');
    } else if (action === 'switch-account') {
      const chooserUrl = 'https://accounts.google.com/AccountChooser?continue=https://gemini.google.com/app';
      if (configStore.get().loginMode === 'firefox') {
        openCompatLoginWindow(chooserUrl);
      } else if (geminiView && !geminiView.webContents.isDestroyed()) {
        geminiView.webContents.loadURL(chooserUrl);
      }
    } else if (action === 'clear-session') {
      clearGoogleSession().catch(() => {});
    } else if (action === 'open-web-widget') {
      if (geminiView && !geminiView.webContents.isDestroyed()) {
        geminiView.webContents.send('gemini:open-web-account-widget');
      }
    } else if (action === 'open-web-more') {
      if (geminiView && !geminiView.webContents.isDestroyed()) {
        geminiView.webContents.send('gemini:open-web-more-menu');
      }
    }
    return { ok: true };
  });

  handle('action:region-screenshot', () => triggerRegionScreenshotAsk());
  handle('action:send-clipboard', () => triggerSendClipboardToGemini());

  handle('config:get', () => ({ ...configStore.get(), apiKeyLocked: configStore.isApiKeyLocked(), supportedModels: SUPPORTED_MODELS }));

  handle('config:save', async (_e, patch) => {
    appearancePreview = null;
    const prev = configStore.get();
    const next = configStore.update(patch);
    // 仅在代理设置变化时重新应用（会断开现有连接，避免打断正在生成的回答）
    if (prev.proxyMode !== next.proxyMode || prev.proxyUrl !== next.proxyUrl) {
      await applyProxySettings(next);
    }
    const failed = registerGlobalShortcuts();
    applyTheme(next);
    createAppMenu();
    applyAlwaysOnTop(next.alwaysOnTop);
    applyPageZoom(next.pageZoom);
    applyBackgroundThrottling(next.keepAliveInBackground);
    if (prev.loginMode !== next.loginMode && loginWindow && !loginWindow.isDestroyed()) loginWindow.close();
    broadcastState();
    if (failed.length) {
      sendToast(`设置已保存，但以下快捷键注册失败（可能与其他应用冲突或重复）：${failed.join('、')}`, 'warn');
    } else {
      sendToast('设置已保存并立即生效', 'success');
    }
    return { ...next, failedShortcuts: failed };
  });

  handle('macos:check-permissions', () => checkMacOSPermissions());
  handle('macos:repair-permissions', () => repairMacOSPermissions());
  handle('macos:open-permission-pane', (_e, pane) => {
    if (!IS_MAC) return false;
    if (pane === 'accessibility') {
      try {
        systemPreferences.isTrustedAccessibilityClient(true);
      } catch {
        // ignore
      }
      shell.openExternal('x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility');
      return true;
    }
    if (pane === 'screen') {
      // 主动触发一次屏幕录制访问请求（CGRequestScreenCaptureAccess），确保 Gemini 出现在系统设置列表中
      if (desktopCapturer && typeof desktopCapturer.getSources === 'function') {
        desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 1, height: 1 } }).catch(() => {});
      }
      shell.openExternal('x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture');
      return true;
    }
    return false;
  });

  handle('cu:start', (_e, prompt, options = {}) => {
    const opts = computerUseOptions({ prompt });
    assertComputerUsePermissions();
    const kind = options && options.continueContext ? 'continue' : 'new';
    cuAgent.start(kind, opts);
    broadcastState();
    return { started: true };
  });

  handle('cu:resume', () => {
    const opts = computerUseOptions();
    assertComputerUsePermissions();
    cuAgent.start('resume', opts);
    broadcastState();
    return { started: true };
  });

  handle('cu:reset-context', () => {
    cuAgent.resetContext();
    broadcastState();
    return { ok: true };
  });

  handle('cu:stop', () => {
    stopComputerUse('已手动停止 Computer Use 任务。');
    broadcastState();
    return { stopped: true };
  });

  handle('cu:confirm', (_e, approved) => {
    cuAgent.resolveConfirmation(Boolean(approved));
    return { ok: true };
  });
}

// 平滑滚动与前进后退缓存优化（不强行绕过 Chromium Intel 老核显 GPU 黑名单，亦移除过时的 UseSkiaRenderer）
if (app.commandLine && typeof app.commandLine.appendSwitch === 'function') {
  app.commandLine.appendSwitch('enable-smooth-scrolling');
  app.commandLine.appendSwitch('enable-features', 'CanvasOopRasterization,BackForwardCache');
}

app.setName(APP_INTERNAL_NAME);
app.setPath('userData', path.join(app.getPath('appData'), APP_INTERNAL_NAME));
if (typeof app.setAboutPanelOptions === 'function') {
  app.setAboutPanelOptions({
    applicationName: APP_DISPLAY_NAME,
    applicationVersion: app.getVersion(),
    copyright: 'Gemini desktop client for Intel Macs',
  });
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => showAndFocusWindow());

  app.whenReady().then(async () => {
    // 明确确保 macOS 启动时以常规应用形态在 Dock 右侧显示，不被隐藏
    if (IS_MAC) {
      if (typeof app.setActivationPolicy === 'function') {
        try {
          app.setActivationPolicy('regular');
        } catch {
          // ignore
        }
      }
      if (app.dock) {
        if (typeof app.dock.show === 'function') app.dock.show();
        if (typeof app.dock.setMenu === 'function') app.dock.setMenu(buildDockMenu());
      }
    }

    setupUiProtocol();
    configStore = new ConfigStore(app.getPath('userData'), {
      secretCrypto: createSafeStorageCrypto(safeStorage),
    });
    applyTheme(configStore.get());
    nativeTheme.on('updated', () => {
      refreshWindowBackgrounds();
      broadcastState();
    });
    setupGeminiSession();
    await applyProxySettings(configStore.get(), { resetConnections: false });

    automation = new MacOSAutomation({ screen, nativeImage, clipboard });
    const apiSession = getApiSession();
    cuAgent = new ComputerUseAgent({
      automation,
      fetchImpl: typeof apiSession.fetch === 'function'
        ? (url, init) => apiSession.fetch(url, init)
        : (url, init) => net.fetch(url, init),
      onEvent: (event) => {
        if (event.type === 'progress') {
          cuProgress = { turn: event.turn, turnLimit: event.turnLimit };
          updateTrayTitle();
        } else if (event.type === 'finished') {
          cuProgress = null;
          updateTrayTitle();
        }
        if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('cu:event', event);
        if (event.type === 'finished' || event.type === 'progress') broadcastState();
      },
      hooks: {
        prepareForAction: () => hideForAutomation(),
        requestUserAttention: async () => {
          showAndFocusWindow();
          setDrawerOpen(true);
          await sleep(150);
        },
        onTaskEnd: async () => {
          showAndFocusWindow();
          setDrawerOpen(true);
        },
      },
    });

    setupIpcHandlers();
    createAppMenu();
    createMainWindow();
    createTray();
    const failed = registerGlobalShortcuts();
    if (failed.length) {
      setTimeout(() => sendToast(`以下全局快捷键注册失败（可能被其他应用占用）：${failed.join('、')}，可在设置中修改`, 'warn'), 2500);
    }

    app.on('activate', () => showAndFocusWindow());
  });

  app.on('before-quit', () => {
    isQuitting = true;
    stopComputerUse('应用正在退出。');
    if (resizeSaveTimer) {
      clearTimeout(resizeSaveTimer);
      resizeSaveTimer = null;
      if (mainWindow && !mainWindow.isDestroyed() && !mainWindow.isMinimized() && !mainWindow.isFullScreen()) {
        const b = typeof mainWindow.getBounds === 'function'
          ? mainWindow.getBounds()
          : (() => {
            const [width, height] = mainWindow.getSize();
            return { width, height };
          })();
        if (configStore) configStore.update({ windowBounds: b }, { deferSave: true });
      }
    }
    if (configStore) configStore.flush();
  });

  app.on('window-all-closed', () => {
    if (!IS_MAC) app.quit();
  });

  app.on('will-quit', () => {
    globalShortcut.unregisterAll();
  });
}
