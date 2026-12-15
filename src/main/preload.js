'use strict';

const { contextBridge, ipcRenderer } = require('electron');

function subscribe(channel, cb) {
  const handler = (_e, data) => cb(data);
  ipcRenderer.on(channel, handler);
  return () => ipcRenderer.removeListener(channel, handler);
}

contextBridge.exposeInMainWorld('geminiIntel', {
  // Window & Web navigation
  webReload: () => ipcRenderer.invoke('web:reload'),
  webHome: () => ipcRenderer.invoke('web:home'),
  webGoBack: () => ipcRenderer.invoke('web:back'),
  webGoForward: () => ipcRenderer.invoke('web:forward'),
  webToggleSidebar: () => ipcRenderer.invoke('web:toggle-sidebar'),
  webOpenSearch: () => ipcRenderer.invoke('web:open-search'),
  findInPage: (text, options) => ipcRenderer.invoke('web:find-in-page', text, options || {}),
  stopFindInPage: () => ipcRenderer.invoke('web:stop-find-in-page'),
  toggleAlwaysOnTop: () => ipcRenderer.invoke('window:toggle-always-on-top'),
  toggleDrawer: (open) => ipcRenderer.invoke('window:toggle-drawer', open),
  openSettings: () => ipcRenderer.invoke('window:open-settings'),
  closeSettings: () => ipcRenderer.invoke('window:close-settings'),
  getState: () => ipcRenderer.invoke('app:get-state'),
  clearGoogleSession: () => ipcRenderer.invoke('app:clear-google-session'),
  setTheme: (theme) => ipcRenderer.invoke('app:set-theme', theme),
  previewAppearance: (patch) => ipcRenderer.invoke('app:preview-appearance', patch),
  saveAppearance: (patch, options) => ipcRenderer.invoke('app:save-appearance', patch, options || {}),
  accountPopoverAction: (action) => ipcRenderer.invoke('account:action', action),
  resizeAccountPopover: (height) => ipcRenderer.invoke('account:resize', height),

  // Quick Desktop Actions
  regionScreenshotAsk: () => ipcRenderer.invoke('action:region-screenshot'),
  sendClipboardToGemini: () => ipcRenderer.invoke('action:send-clipboard'),

  // Settings
  getConfig: () => ipcRenderer.invoke('config:get'),
  saveConfig: (patch) => ipcRenderer.invoke('config:save', patch),

  // macOS Permissions
  checkPermissions: () => ipcRenderer.invoke('macos:check-permissions'),
  openPermissionPane: (pane) => ipcRenderer.invoke('macos:open-permission-pane', pane),
  repairPermissions: () => ipcRenderer.invoke('macos:repair-permissions'),

  // Computer Use Agent
  startComputerUse: (prompt, options) => ipcRenderer.invoke('cu:start', prompt, options || {}),
  resumeComputerUse: () => ipcRenderer.invoke('cu:resume'),
  resetComputerUseContext: () => ipcRenderer.invoke('cu:reset-context'),
  stopComputerUse: () => ipcRenderer.invoke('cu:stop'),
  confirmComputerUse: (approved) => ipcRenderer.invoke('cu:confirm', approved),

  // Push events from main
  onStateChanged: (cb) => subscribe('app:state-changed', cb),
  onComputerUseEvent: (cb) => subscribe('cu:event', cb),
  onToast: (cb) => subscribe('app:toast', cb),
  onPageTheme: (cb) => subscribe('app:page-theme', cb),
  onAccountPopoverData: (cb) => subscribe('account:data', cb),
  onFindToggle: (cb) => subscribe('app:find-toggle', cb),
  onFindResult: (cb) => subscribe('app:find-result', cb),
});
