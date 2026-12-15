const api = window.geminiIntel;

const $ = (id) => document.getElementById(id);

const fields = {
  apiKey: $('apiKey'),
  model: $('model'),
  maxTurns: $('maxTurns'),
  hideDuringAction: $('hideDuringAction'),
  promptInjectionDetection: $('promptInjectionDetection'),
  stepConfirm: $('stepConfirm'),
  loginMode: $('loginMode'),
  sidebarFontSize: $('sidebarFontSize'),
  sidebarSelectedBold: $('sidebarSelectedBold'),
  antigravityFont: $('antigravityFont'),
  nativeAccountPopover: $('nativeAccountPopover'),
  hideDownloadAppPromo: $('hideDownloadAppPromo'),
  keepAliveInBackground: $('keepAliveInBackground'),
  pageZoom: $('pageZoom'),
  proxyMode: $('proxyMode'),
  proxyUrl: $('proxyUrl'),
  toggleShortcut: $('toggleShortcut'),
  screenshotShortcut: $('screenshotShortcut'),
  clipboardShortcut: $('clipboardShortcut'),
  stopComputerUseShortcut: $('stopComputerUseShortcut'),
};

const SHORTCUT_KEYS = ['toggleShortcut', 'screenshotShortcut', 'clipboardShortcut', 'stopComputerUseShortcut'];
const SHORTCUT_LABELS = {
  toggleShortcut: '呼出 / 隐藏主界面',
  screenshotShortcut: '区域截图并提问',
  clipboardShortcut: '发送剪贴板',
  stopComputerUseShortcut: '紧急停止',
};

const btnToggleKey = $('btn-toggle-key');
const btnSave = $('btn-save');
const btnCancel = $('btn-cancel');
const btnClearSession = $('btn-clear-session');
const btnRepairPerm = $('btn-repair-perm');
const btnSidebarAuto = $('btn-sidebar-auto');
const btnSidebarOff = $('btn-sidebar-off');
const btnZoomReset = $('btn-zoom-reset');
const sidebarFontValue = $('sidebarFontValue');
const pageZoomValue = $('pageZoomValue');
const saveStatus = $('save-status');
const stAx = $('st-ax');
const stScreen = $('st-screen');
const engineInfo = $('engine-info');
const shortcutStatus = $('shortcut-status');
const modelList = $('model-list');
const themeButtons = [...document.querySelectorAll('#theme-group [data-theme]')];

let sidebarFontMode = 'match';
let appearanceRaf = 0;
let pendingAppearance = {};
let recordingKey = null;
const shortcutValues = {
  toggleShortcut: 'Alt+Space',
  screenshotShortcut: 'Alt+Shift+S',
  clipboardShortcut: 'Alt+Shift+V',
  stopComputerUseShortcut: 'CommandOrControl+Shift+Escape',
};
let lastRegisteredShortcuts = {};

/** 将 Electron Accelerator 字符串格式化为直观的 macOS 按键符号（如 CommandOrControl+Shift+Escape → ⌘⇧⎋） */
function formatAcceleratorForMac(accel) {
  const raw = String(accel || '').trim();
  if (!raw) return '未设置';
  const tokenMap = {
    commandorcontrol: '⌘',
    cmdorctrl: '⌘',
    command: '⌘',
    cmd: '⌘',
    control: '⌃',
    ctrl: '⌃',
    alt: '⌥',
    option: '⌥',
    shift: '⇧',
    super: '⌘',
    space: 'Space',
    escape: '⎋',
    esc: '⎋',
    return: '↩',
    enter: '↩',
    tab: '⇥',
    backspace: '⌫',
    delete: '⌦',
    up: '↑',
    down: '↓',
    left: '←',
    right: '→',
  };
  return raw
    .split('+')
    .map((part) => {
      const k = part.trim();
      const mapped = tokenMap[k.toLowerCase()];
      return mapped || (k.length === 1 ? k.toUpperCase() : k);
    })
    .join(' ');
}

/** 将 KeyboardEvent 转为标准 Electron Accelerator（仅接受带至少一个修饰键的组合键） */
function keyboardEventToAccelerator(event) {
  const mods = [];
  if (event.metaKey) mods.push('CommandOrControl');
  if (event.ctrlKey) mods.push('Control');
  if (event.altKey) mods.push('Alt');
  if (event.shiftKey) mods.push('Shift');

  const ignoreOnlyMod = new Set(['Meta', 'Control', 'Alt', 'Shift', 'CapsLock', 'Fn', 'Dead', 'Process']);
  if (ignoreOnlyMod.has(event.key)) return null;

  const code = String(event.code || '');
  let mainKey = '';
  if (code === 'Space' || event.key === ' ') mainKey = 'Space';
  else if (code === 'Escape' || event.key === 'Escape') mainKey = 'Escape';
  else if (code === 'Enter') mainKey = 'Return';
  else if (code === 'Tab') mainKey = 'Tab';
  else if (code === 'Backspace') mainKey = 'Backspace';
  else if (code === 'Delete') mainKey = 'Delete';
  else if (code.startsWith('Arrow')) mainKey = code.slice(5);
  else if (/^Key([A-Z])$/.test(code)) mainKey = code.slice(3);
  else if (/^Digit(\d)$/.test(code)) mainKey = code.slice(5);
  else if (/^F(\d{1,2})$/.test(code)) mainKey = code;
  else if (code === 'Minus') mainKey = '-';
  else if (code === 'Equal') mainKey = '=';
  else if (code === 'BracketLeft') mainKey = '[';
  else if (code === 'BracketRight') mainKey = ']';
  else if (code === 'Backslash') mainKey = '\\';
  else if (code === 'Semicolon') mainKey = ';';
  else if (code === 'Quote') mainKey = "'";
  else if (code === 'Comma') mainKey = ',';
  else if (code === 'Period') mainKey = '.';
  else if (code === 'Slash') mainKey = '/';
  else if (code === 'Backquote') mainKey = '`';
  else if (event.key && event.key.length === 1) mainKey = event.key.toUpperCase();

  if (!mainKey) return null;
  if (mods.length === 0 && !/^F\d{1,2}$/.test(mainKey)) return null;
  return [...mods, mainKey].join('+');
}

function findLocalShortcutConflicts() {
  const seen = new Map();
  const conflictKeys = new Set();
  for (const key of SHORTCUT_KEYS) {
    const val = (shortcutValues[key] || '').trim().toLowerCase();
    if (!val) continue;
    if (seen.has(val)) {
      conflictKeys.add(seen.get(val));
      conflictKeys.add(key);
    } else {
      seen.set(val, key);
    }
  }
  return conflictKeys;
}

function renderShortcutRecorders() {
  const conflicts = findLocalShortcutConflicts();
  for (const key of SHORTCUT_KEYS) {
    const btn = fields[key];
    if (!btn) continue;
    const isRec = recordingKey === key;
    const isConflict = conflicts.has(key);
    btn.classList.toggle('recording', isRec);
    btn.classList.toggle('conflict', isConflict);
    btn.textContent = '';
    const keysSpan = document.createElement('span');
    keysSpan.className = 'rec-keys';
    const tagSpan = document.createElement('span');
    tagSpan.className = 'rec-tag';
    if (isRec) {
      keysSpan.textContent = '请按下组合键…';
      tagSpan.textContent = 'Esc 取消';
    } else {
      keysSpan.textContent = formatAcceleratorForMac(shortcutValues[key]);
      tagSpan.textContent = isConflict ? '冲突' : '录制';
    }
    btn.title = `${shortcutValues[key] || '未设置'}（点击录制，右键恢复默认）`;
    btn.appendChild(keysSpan);
    btn.appendChild(tagSpan);
  }
  if (conflicts.size) {
    const names = [...conflicts].map((k) => SHORTCUT_LABELS[k] || k).join('、');
    shortcutStatus.textContent = `⚠ 快捷键重复冲突：${names}，请重新录制其中一项`;
    shortcutStatus.className = 'hint text-warn';
  } else {
    renderShortcutStatus(lastRegisteredShortcuts);
  }
}

function startRecordingShortcut(key) {
  recordingKey = key;
  renderShortcutRecorders();
}

function stopRecordingShortcut() {
  if (!recordingKey) return;
  recordingKey = null;
  renderShortcutRecorders();
}

for (const key of SHORTCUT_KEYS) {
  const btn = fields[key];
  if (!btn) continue;
  btn.addEventListener('click', () => {
    if (recordingKey === key) stopRecordingShortcut();
    else startRecordingShortcut(key);
  });
  btn.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    const def = btn.dataset.default || '';
    if (def) {
      shortcutValues[key] = def;
      if (recordingKey === key) recordingKey = null;
      renderShortcutRecorders();
    }
  });
}

window.addEventListener('keydown', (e) => {
  if (!recordingKey) return;
  e.preventDefault();
  e.stopPropagation();
  if (e.key === 'Escape' && !e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey) {
    stopRecordingShortcut();
    return;
  }
  const accel = keyboardEventToAccelerator(e);
  if (!accel) return;
  shortcutValues[recordingKey] = accel;
  recordingKey = null;
  renderShortcutRecorders();
}, true);

function showAutoSaveHint() {
  saveStatus.textContent = '✓ 已自动保存并生效';
}

function saveAppearanceNow(patch, { deferSave = false } = {}) {
  pendingAppearance = { ...pendingAppearance, ...(patch || {}) };
  if (appearanceRaf) return;
  appearanceRaf = requestAnimationFrame(() => {
    appearanceRaf = 0;
    const payload = pendingAppearance;
    pendingAppearance = {};
    if (typeof api.saveAppearance === 'function') {
      api.saveAppearance(payload, { deferSave }).then(showAutoSaveHint).catch(() => {});
    } else if (typeof api.previewAppearance === 'function') {
      api.previewAppearance(payload).catch(() => {});
    }
  });
}

function updateSliderFill(inputEl) {
  const min = Number(inputEl.min);
  const max = Number(inputEl.max);
  const val = Number(inputEl.value);
  const pct = max > min ? ((val - min) / (max - min)) * 100 : 0;
  inputEl.style.setProperty('--pct', `${Math.max(0, Math.min(100, pct)).toFixed(2)}%`);
}

function renderSidebarFontControl() {
  const sz = Number(fields.sidebarFontSize.value) || 14;
  updateSliderFill(fields.sidebarFontSize);
  const isCustom = sidebarFontMode === 'custom';
  // 自动/原样模式下滑块置灰，明确传达当前未锁定固定像素，拖动后立即切回自定义并高亮
  fields.sidebarFontSize.classList.toggle('is-auto', !isCustom);
  btnSidebarAuto.classList.toggle('active', sidebarFontMode === 'match' || sidebarFontMode === 'smaller');
  btnSidebarOff.classList.toggle('active', sidebarFontMode === 'off');
  if (isCustom) {
    sidebarFontValue.textContent = `${sz % 1 === 0 ? sz : sz.toFixed(1)} px`;
  } else if (sidebarFontMode === 'off') {
    sidebarFontValue.textContent = '原样';
  } else {
    sidebarFontValue.textContent = '跟随正文';
  }
}

function renderZoomControl() {
  const pct = Math.round(Number(fields.pageZoom.value) || 100);
  updateSliderFill(fields.pageZoom);
  pageZoomValue.textContent = `${pct}%`;
  btnZoomReset.classList.toggle('active', pct === 100);
}

fields.sidebarFontSize.addEventListener('input', () => {
  sidebarFontMode = 'custom';
  renderSidebarFontControl();
  saveAppearanceNow({
    sidebarFont: 'custom',
    sidebarFontSize: Number(fields.sidebarFontSize.value) || 14,
  }, { deferSave: true });
});

btnSidebarAuto.addEventListener('click', () => {
  sidebarFontMode = 'match';
  renderSidebarFontControl();
  saveAppearanceNow({ sidebarFont: 'match' });
});

btnSidebarOff.addEventListener('click', () => {
  sidebarFontMode = 'off';
  renderSidebarFontControl();
  saveAppearanceNow({ sidebarFont: 'off' });
});

fields.pageZoom.addEventListener('input', () => {
  renderZoomControl();
  saveAppearanceNow({ pageZoom: (Number(fields.pageZoom.value) || 100) / 100 }, { deferSave: true });
});

btnZoomReset.addEventListener('click', () => {
  fields.pageZoom.value = '100';
  renderZoomControl();
  saveAppearanceNow({ pageZoom: 1 });
});

fields.antigravityFont.addEventListener('change', () => {
  saveAppearanceNow({ antigravityFont: fields.antigravityFont.checked });
});
fields.nativeAccountPopover.addEventListener('change', () => {
  saveAppearanceNow({ nativeAccountPopover: fields.nativeAccountPopover.checked });
});
fields.hideDownloadAppPromo.addEventListener('change', () => {
  saveAppearanceNow({ hideDownloadAppPromo: fields.hideDownloadAppPromo.checked });
});
fields.sidebarSelectedBold.addEventListener('change', () => {
  saveAppearanceNow({ sidebarSelectedBold: fields.sidebarSelectedBold.checked });
});
fields.keepAliveInBackground.addEventListener('change', () => {
  saveAppearanceNow({ keepAliveInBackground: fields.keepAliveInBackground.checked });
});

function renderTheme(theme) {
  for (const btn of themeButtons) {
    const on = btn.dataset.theme === theme;
    btn.classList.toggle('active', on);
    btn.setAttribute('aria-checked', String(on));
  }
}

themeButtons.forEach((btn) => {
  btn.addEventListener('click', async () => {
    renderTheme(btn.dataset.theme);
    try {
      await api.setTheme(btn.dataset.theme);
      showAutoSaveHint();
    } catch (err) {
      saveStatus.textContent = `切换主题失败：${cleanError(err)}`;
    }
  });
});

function cleanError(err) {
  const msg = (err && err.message) || String(err || '未知错误');
  return msg.replace(/^Error invoking remote method '[^']+':\s*(?:Error:\s*)?/, '');
}

btnToggleKey.addEventListener('click', () => {
  const hidden = fields.apiKey.type === 'password';
  fields.apiKey.type = hidden ? 'text' : 'password';
  btnToggleKey.textContent = hidden ? '隐藏' : '显示';
});

fields.proxyMode.addEventListener('change', () => {
  fields.proxyUrl.disabled = fields.proxyMode.value !== 'custom';
});

document.querySelectorAll('[data-pane]').forEach((btn) => {
  btn.addEventListener('click', () => api.openPermissionPane(btn.dataset.pane));
});
if (btnRepairPerm) {
  btnRepairPerm.addEventListener('click', () => api.repairPermissions());
}

btnCancel.addEventListener('click', () => api.closeSettings());

btnClearSession.addEventListener('click', async () => {
  try {
    await api.clearGoogleSession();
  } catch (err) {
    saveStatus.textContent = `清除失败：${cleanError(err)}`;
  }
});

function renderShortcutStatus(registered) {
  lastRegisteredShortcuts = registered || {};
  const failed = Object.entries(lastRegisteredShortcuts)
    .filter(([, ok]) => ok === false)
    .map(([key]) => SHORTCUT_LABELS[key] || key);
  shortcutStatus.textContent = failed.length ? `⚠ 未能注册：${failed.join('、')}（可能与其他应用冲突或重复）` : '';
  shortcutStatus.className = failed.length ? 'hint text-warn' : 'hint';
}

btnSave.addEventListener('click', async () => {
  stopRecordingShortcut();
  const conflicts = findLocalShortcutConflicts();
  if (conflicts.size) {
    saveStatus.textContent = '存在重复的全局快捷键，请先修改冲突项';
    return;
  }
  if (fields.proxyMode.value === 'custom' && !fields.proxyUrl.value.trim()) {
    saveStatus.textContent = '请填写自定义代理地址，例如 http://127.0.0.1:7890';
    fields.proxyUrl.focus();
    return;
  }
  saveStatus.textContent = '保存中…';
  btnSave.disabled = true;
  try {
    const next = await api.saveConfig({
      apiKey: fields.apiKey.value.trim(),
      model: fields.model.value.trim(),
      maxTurns: Number(fields.maxTurns.value || 20),
      hideDuringAction: fields.hideDuringAction.checked,
      promptInjectionDetection: fields.promptInjectionDetection.checked,
      stepConfirm: fields.stepConfirm.checked,
      loginMode: fields.loginMode.value,
      sidebarFont: sidebarFontMode,
      sidebarFontSize: Number(fields.sidebarFontSize.value) || 14,
      sidebarSelectedBold: fields.sidebarSelectedBold.checked,
      antigravityFont: fields.antigravityFont.checked,
      nativeAccountPopover: fields.nativeAccountPopover.checked,
      hideDownloadAppPromo: fields.hideDownloadAppPromo.checked,
      keepAliveInBackground: fields.keepAliveInBackground.checked,
      pageZoom: Math.round(Number(fields.pageZoom.value) || 100) / 100,
      proxyMode: fields.proxyMode.value,
      proxyUrl: fields.proxyUrl.value.trim(),
      toggleShortcut: shortcutValues.toggleShortcut,
      screenshotShortcut: shortcutValues.screenshotShortcut,
      clipboardShortcut: shortcutValues.clipboardShortcut,
      stopComputerUseShortcut: shortcutValues.stopComputerUseShortcut,
    });
    fields.model.value = next.model;
    const state = await api.getState();
    if (apiKeyLockedHint) {
      apiKeyLockedHint.classList.toggle('hidden', !state.apiKeyLocked);
    }
    fields.apiKey.placeholder = state.apiKeyLocked ? '钥匙串未授权（原有 Key 已保留，留空不覆盖）' : 'AIza...';
    renderShortcutStatus(state.registeredShortcuts);
    if (next.failedShortcuts && next.failedShortcuts.length) {
      saveStatus.textContent = '已保存，但部分快捷键未生效';
    } else {
      saveStatus.textContent = '✓ 已保存并生效';
    }
  } catch (err) {
    saveStatus.textContent = `保存失败：${cleanError(err)}`;
  } finally {
    btnSave.disabled = false;
  }
});

const apiKeyLockedHint = $('api-key-locked-hint');

async function load() {
  const [cfg, state] = await Promise.all([api.getConfig(), api.getState()]);
  modelList.innerHTML = '';
  for (const id of cfg.supportedModels || []) {
    const opt = document.createElement('option');
    opt.value = id;
    modelList.appendChild(opt);
  }
  fields.apiKey.value = cfg.apiKey || '';
  const keyLocked = Boolean(cfg.apiKeyLocked || (state && state.apiKeyLocked));
  if (apiKeyLockedHint) {
    apiKeyLockedHint.classList.toggle('hidden', !keyLocked);
  }
  fields.apiKey.placeholder = keyLocked ? '钥匙串未授权（原有 Key 已保留，留空不覆盖）' : 'AIza...';
  fields.model.value = cfg.model || '';
  fields.maxTurns.value = String(cfg.maxTurns || 20);
  fields.hideDuringAction.checked = cfg.hideDuringAction !== false;
  fields.promptInjectionDetection.checked = cfg.promptInjectionDetection !== false;
  fields.stepConfirm.checked = Boolean(cfg.stepConfirm);
  fields.loginMode.value = cfg.loginMode || 'native';

  sidebarFontMode = cfg.sidebarFont || 'match';
  fields.sidebarFontSize.value = String(cfg.sidebarFontSize || 14);
  renderSidebarFontControl();

  const zoomPct = Math.round((Number(cfg.pageZoom) || 1) * 100);
  fields.pageZoom.value = String(Math.max(50, Math.min(200, zoomPct)));
  renderZoomControl();

  fields.sidebarSelectedBold.checked = Boolean(cfg.sidebarSelectedBold);
  fields.antigravityFont.checked = cfg.antigravityFont !== false;
  fields.nativeAccountPopover.checked = cfg.nativeAccountPopover !== false;
  fields.hideDownloadAppPromo.checked = cfg.hideDownloadAppPromo !== false;
  fields.keepAliveInBackground.checked = Boolean(cfg.keepAliveInBackground);

  renderTheme(cfg.theme || 'system');
  fields.proxyMode.value = cfg.proxyMode || 'system';
  fields.proxyUrl.value = cfg.proxyUrl || '';
  fields.proxyUrl.disabled = fields.proxyMode.value !== 'custom';
  shortcutValues.toggleShortcut = cfg.toggleShortcut || 'Alt+Space';
  shortcutValues.screenshotShortcut = cfg.screenshotShortcut || 'Alt+Shift+S';
  shortcutValues.clipboardShortcut = cfg.clipboardShortcut || 'Alt+Shift+V';
  shortcutValues.stopComputerUseShortcut = cfg.stopComputerUseShortcut || 'CommandOrControl+Shift+Escape';

  engineInfo.textContent = `当前内核：Electron ${state.electronVersion} / Chromium ${state.chromeVersion}（${state.arch}）。`;
  renderShortcutStatus(state.registeredShortcuts);
  renderShortcutRecorders();

  const perms = await api.checkPermissions();
  const isMac = perms.platform === 'darwin';
  stAx.textContent = isMac ? (perms.accessibility ? '已授权' : '未授权') : '非 macOS';
  stAx.className = perms.accessibility ? 'text-ok' : 'text-warn';
  const scrOk = perms.screenRecording === 'granted';
  stScreen.textContent = isMac ? (scrOk ? '已授权' : '未授权') : '非 macOS';
  stScreen.className = scrOk ? 'text-ok' : 'text-warn';
}

load().catch((err) => {
  saveStatus.textContent = `加载设置失败：${cleanError(err)}`;
});
