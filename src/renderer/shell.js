const api = window.geminiIntel;

const $ = (id) => document.getElementById(id);

/* ---------------- 主题：工具栏颜色与左右 Antigravity 分界线同步 ---------------- */
const rootEl = document.documentElement;
const darkQuery = window.matchMedia('(prefers-color-scheme: dark)');
let pageTheme = null;

function updateSidebarToggleVisual() {
  if (!btnSidebarToggle) return;
  const open = pageTheme ? Number(pageTheme.sideWidth) >= 150 : true;
  btnSidebarToggle.classList.toggle('is-open', open);
  btnSidebarToggle.setAttribute('aria-pressed', String(open));
  btnSidebarToggle.title = open ? '收起侧边栏' : '展开侧边栏';
}

function applyTone() {
  const dark = pageTheme ? Boolean(pageTheme.dark) : darkQuery.matches;
  rootEl.dataset.tone = dark ? 'dark' : 'light';
  if (pageTheme) {
    rootEl.style.setProperty('--toolbar-main', pageTheme.main);
  } else {
    rootEl.style.removeProperty('--toolbar-main');
  }
  updateSidebarToggleVisual();
}

const btnSidebarToggle = $('btn-sidebar-toggle');
const btnNavBack = $('btn-nav-back');
const btnNavForward = $('btn-nav-forward');
const btnNavHome = $('btn-nav-home');
const btnWebSearch = $('btn-web-search');

applyTone();
darkQuery.addEventListener('change', applyTone);
api.onPageTheme((theme) => {
  pageTheme = theme && theme.main ? theme : null;
  applyTone();
});

const btnCu = $('btn-cu');
const btnSettings = $('btn-settings');
const btnCloseDrawer = $('btn-close-drawer');

const cuDrawer = $('cu-drawer');
const cuDot = $('cu-dot');
const cuModelBadge = $('cu-model-badge');
const cuStatusBadge = $('cu-status-badge');
const permCompact = $('perm-compact');
const permDetails = $('perm-details');
const btnTogglePerm = $('btn-toggle-perm');
const permAx = $('perm-ax');
const permScreen = $('perm-screen');
const apiKeyHint = $('api-key-hint');
const btnRepairPerm = $('btn-repair-perm');
const btnRefreshPerm = $('btn-refresh-perm');
const btnOpenKeySettings = $('btn-open-key-settings');

const confirmCard = $('confirm-card');
const confirmReason = $('confirm-reason');
const confirmIntent = $('confirm-intent');
const confirmRawDetails = $('confirm-raw-details');
const confirmDetail = $('confirm-detail');
const confirmPreviewWrap = $('confirm-preview-wrap');
const confirmPreviewCanvas = $('confirm-preview-canvas');
const confirmPreviewCaption = $('confirm-preview-caption');
const btnConfirmAllow = $('btn-confirm-allow');
const btnConfirmDeny = $('btn-confirm-deny');

const findBar = $('find-bar');
const findInput = $('find-input');
const findCount = $('find-count');
const btnFindPrev = $('btn-find-prev');
const btnFindNext = $('btn-find-next');
const btnFindClose = $('btn-find-close');

const cuLog = $('cu-log');
const cuPrompt = $('cu-prompt');
const cuContinueWrap = $('cu-continue-wrap');
const cuContinue = $('cu-continue');
const btnCuResume = $('btn-cu-resume');
const btnCuStart = $('btn-cu-start');
const btnCuStop = $('btn-cu-stop');
const btnClearLog = $('btn-clear-log');
const toastEl = $('toast');

let toastTimer = null;
let lastState = null;
let finishedStatus = null;
let lastPerms = null;
let permDetailsManualOpen = false;

/** "CommandOrControl+Shift+Escape" → "⌘⇧Esc" */
function formatAccelerator(accel) {
  if (!accel) return '';
  const map = {
    commandorcontrol: '⌘', cmdorctrl: '⌘', command: '⌘', cmd: '⌘', super: '⌘', meta: '⌘',
    control: '⌃', ctrl: '⌃', alt: '⌥', option: '⌥', altgr: '⌥', shift: '⇧',
    escape: 'Esc', esc: 'Esc', space: 'Space', return: '↩', enter: '↩', tab: '⇥',
    up: '↑', down: '↓', left: '←', right: '→', plus: '+',
  };
  return String(accel).split('+').map((part) => map[part.trim().toLowerCase()] || part.trim().toUpperCase()).join('');
}

/** ipcRenderer.invoke 抛出的错误带有 "Error invoking remote method 'x': Error: " 前缀，去掉 */
function cleanError(err) {
  const msg = (err && err.message) || String(err || '未知错误');
  return msg.replace(/^Error invoking remote method '[^']+':\s*(?:Error:\s*)?/, '');
}

function showToast(message, level = 'info') {
  toastEl.textContent = message;
  toastEl.title = message;
  toastEl.className = `toast ${level}`;
  void toastEl.offsetWidth;
  clearTimeout(toastTimer);
  const duration = level === 'error' || level === 'warn' ? 7000 : 3200;
  toastTimer = setTimeout(() => toastEl.classList.add('hidden'), duration);
}

function appendLog(kind, title, body) {
  const empty = cuLog.querySelector('.log-empty');
  if (empty) empty.remove();
  const item = document.createElement('div');
  item.className = `log-item ${kind}`;
  const meta = document.createElement('div');
  meta.className = 'log-meta';
  meta.textContent = `${new Date().toLocaleTimeString()} · ${title}`;
  const content = document.createElement('div');
  content.textContent = body;
  item.appendChild(meta);
  item.appendChild(content);
  cuLog.appendChild(item);
  while (cuLog.children.length > 300) cuLog.removeChild(cuLog.firstChild);
  cuLog.scrollTop = cuLog.scrollHeight;
}

function setStatusBadge(text, cls = '') {
  cuStatusBadge.textContent = text;
  cuStatusBadge.className = `badge ${cls}`.trim();
}

function updatePermCollapse() {
  const allReady = Boolean(
    lastState && lastState.hasApiKey
    && lastPerms && lastPerms.platform === 'darwin'
    && lastPerms.accessibility && lastPerms.screenRecording === 'granted'
  );
  if (allReady && !permDetailsManualOpen) {
    permCompact.classList.remove('hidden');
    permDetails.classList.add('hidden');
  } else {
    permCompact.classList.toggle('hidden', !allReady);
    permDetails.classList.remove('hidden');
    if (btnTogglePerm) btnTogglePerm.textContent = allReady ? '收起' : '详情';
  }
}

function applyState(state) {
  if (!state) return;
  lastState = state;
  btnCu.classList.toggle('active', Boolean(state.drawerOpen));
  cuDrawer.classList.toggle('hidden', !state.drawerOpen);
  rootEl.dataset.drawer = state.drawerOpen ? '1' : '0';
  if (btnNavBack) btnNavBack.disabled = !state.canGoBack;
  if (btnNavForward) btnNavForward.disabled = !state.canGoForward;

  cuModelBadge.textContent = state.model || '';
  if (state.hasApiKey) {
    apiKeyHint.textContent = 'Gemini API Key 已配置';
    apiKeyHint.className = 'text-ok';
  } else if (state.apiKeyLocked) {
    apiKeyHint.textContent = '钥匙串未授权，Key 暂不可用';
    apiKeyHint.className = 'text-warn';
  } else {
    apiKeyHint.textContent = '需先配置 Gemini API Key';
    apiKeyHint.className = 'text-warn';
  }
  updatePermCollapse();

  if (state.pageTheme !== undefined) {
    pageTheme = state.pageTheme && state.pageTheme.main ? state.pageTheme : null;
    applyTone();
  }

  const sc = state.shortcuts || {};
  document.querySelectorAll('.stop-hint').forEach((el) => {
    el.textContent = formatAccelerator(sc.stopComputerUseShortcut);
  });

  if (state.cuRunning) {
    cuDot.className = 'status-dot running';
    const p = state.cuProgress;
    setStatusBadge(p ? `运行中 · 第 ${p.turn}/${p.turnLimit} 轮` : '运行中', 'status-running');
    btnCuStart.classList.add('hidden');
    btnCuStop.classList.remove('hidden');
    btnCuResume.classList.add('hidden');
    cuContinueWrap.classList.add('hidden');
  } else {
    cuDot.className = state.hasApiKey ? 'status-dot ready' : 'status-dot';
    if (!finishedStatus) setStatusBadge('待命');
    btnCuStart.classList.remove('hidden');
    btnCuStop.classList.add('hidden');
    confirmCard.classList.add('hidden');
    btnCuResume.classList.toggle('hidden', !state.cuCanResume);
    cuContinueWrap.classList.toggle('hidden', !state.cuCanContinue);
    if (!state.cuCanContinue) cuContinue.checked = false;
  }
}

async function refreshPermissions() {
  try {
    const p = await api.checkPermissions();
    lastPerms = p;
    if (p.platform !== 'darwin') {
      permAx.textContent = '非 macOS';
      permAx.className = 'perm-pill';
      permScreen.textContent = '非 macOS';
      permScreen.className = 'perm-pill';
      updatePermCollapse();
      return;
    }
    permAx.textContent = p.accessibility ? '已授权' : '未授权';
    permAx.className = `perm-pill ${p.accessibility ? 'ok' : 'warn'}`;
    const scrOk = p.screenRecording === 'granted';
    permScreen.textContent = scrOk ? '已授权' : (p.screenRecording === 'denied' ? '已拒绝' : '未授权');
    permScreen.className = `perm-pill ${scrOk ? 'ok' : 'warn'}`;
    updatePermCollapse();
  } catch {
    // ignore
  }
}

if (btnSidebarToggle) {
  btnSidebarToggle.addEventListener('click', () => api.webToggleSidebar());
}
if (btnNavBack) {
  btnNavBack.addEventListener('click', () => api.webGoBack());
}
if (btnNavForward) {
  btnNavForward.addEventListener('click', () => api.webGoForward());
}
if (btnNavHome) {
  btnNavHome.addEventListener('click', () => api.webHome());
}
if (btnWebSearch) {
  btnWebSearch.addEventListener('click', () => api.webOpenSearch());
}

btnCu.addEventListener('click', async () => {
  const open = await api.toggleDrawer();
  if (open) refreshPermissions();
});
btnCloseDrawer.addEventListener('click', () => api.toggleDrawer(false));
btnSettings.addEventListener('click', () => api.openSettings());
btnOpenKeySettings.addEventListener('click', () => api.openSettings());
if (btnRepairPerm) {
  btnRepairPerm.addEventListener('click', () => api.repairPermissions());
}
btnRefreshPerm.addEventListener('click', () => refreshPermissions());
if (btnTogglePerm) {
  btnTogglePerm.addEventListener('click', () => {
    permDetailsManualOpen = !permDetailsManualOpen;
    updatePermCollapse();
  });
}

document.querySelectorAll('[data-pane]').forEach((btn) => {
  btn.addEventListener('click', () => api.openPermissionPane(btn.dataset.pane));
});

document.querySelectorAll('.preset-chip').forEach((chip) => {
  chip.addEventListener('click', () => {
    cuPrompt.value = chip.dataset.prompt || '';
    cuPrompt.focus();
  });
});

btnClearLog.addEventListener('click', () => {
  cuLog.innerHTML = '<div class="log-empty">日志已清空。输入任务并点击「开始操控」。</div>';
});

async function startTask() {
  if (lastState && lastState.cuRunning) return;
  const prompt = cuPrompt.value.trim();
  if (!prompt) {
    showToast('请先输入要执行的桌面任务指令', 'warn');
    cuPrompt.focus();
    return;
  }
  const continueContext = Boolean(cuContinue.checked && !cuContinueWrap.classList.contains('hidden'));
  appendLog('info', continueContext ? '用户指令（延续上一轮）' : '用户任务', prompt);
  btnCuStart.disabled = true;
  try {
    finishedStatus = null;
    await api.startComputerUse(prompt, { continueContext });
    cuPrompt.value = '';
  } catch (err) {
    const msg = cleanError(err);
    appendLog('error', '无法启动', msg);
    showToast(msg, 'error');
    refreshPermissions();
  } finally {
    btnCuStart.disabled = false;
  }
}

async function resumeTask() {
  btnCuResume.disabled = true;
  try {
    finishedStatus = null;
    appendLog('info', '继续执行', '接着执行上一个任务的剩余步骤');
    await api.resumeComputerUse();
  } catch (err) {
    const msg = cleanError(err);
    appendLog('error', '无法继续', msg);
    showToast(msg, 'error');
  } finally {
    btnCuResume.disabled = false;
  }
}

btnCuStart.addEventListener('click', startTask);
btnCuResume.addEventListener('click', resumeTask);
cuPrompt.addEventListener('keydown', (e) => {
  if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
    e.preventDefault();
    startTask();
  }
});

btnCuStop.addEventListener('click', () => api.stopComputerUse());

function resolveConfirm(approved) {
  confirmCard.classList.add('hidden');
  if (confirmPreviewWrap) confirmPreviewWrap.classList.add('hidden');
  if (approved) setStatusBadge('运行中', 'status-running');
  api.confirmComputerUse(Boolean(approved));
}

btnConfirmAllow.addEventListener('click', () => resolveConfirm(true));
btnConfirmDeny.addEventListener('click', () => resolveConfirm(false));

// 安全确认卡片展开时，Esc 与 Enter 默认走「拒绝并停止」（除非焦点已显式切至允许按钮），防止误确认
window.addEventListener('keydown', (e) => {
  if (!confirmCard.classList.contains('hidden')) {
    if (e.key === 'Escape') {
      e.preventDefault();
      resolveConfirm(false);
      return;
    }
    if (e.key === 'Enter' && document.activeElement !== btnConfirmAllow) {
      e.preventDefault();
      resolveConfirm(false);
      return;
    }
  }
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'f') {
    e.preventDefault();
    openFindBar();
  }
});

/* ---------------- ⌘F 对话内查找 ---------------- */
let findLastQuery = '';

function openFindBar() {
  if (!findBar) return;
  findBar.classList.remove('hidden');
  toastEl.classList.add('hidden');
  findInput.focus();
  findInput.select();
  if (findInput.value) triggerFind(true, false);
}

function closeFindBar() {
  if (!findBar || findBar.classList.contains('hidden')) return;
  findBar.classList.add('hidden');
  findCount.textContent = '';
  findLastQuery = '';
  if (typeof api.stopFindInPage === 'function') api.stopFindInPage().catch(() => {});
}

function triggerFind(forward = true, isFollowUp = false) {
  const q = findInput.value;
  if (!q) {
    findCount.textContent = '';
    findLastQuery = '';
    if (typeof api.stopFindInPage === 'function') api.stopFindInPage().catch(() => {});
    return;
  }
  // N3：Electron findInPage 的 findNext 语义对应 Chromium new_session：
  // 首次/变更输入为 true（开始新查找会话），同一词按回车或上下箭头为 false（在当前会话跳到下一/上一处）
  const isNewSession = !(isFollowUp && q === findLastQuery);
  findLastQuery = q;
  if (typeof api.findInPage === 'function') {
    api.findInPage(q, { forward, findNext: isNewSession }).catch(() => {});
  }
}

if (findInput) {
  findInput.addEventListener('input', () => triggerFind(true, false));
  findInput.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      closeFindBar();
    } else if (e.key === 'Enter') {
      e.preventDefault();
      triggerFind(!e.shiftKey, true);
    }
  });
}
if (btnFindPrev) btnFindPrev.addEventListener('click', () => triggerFind(false, true));
if (btnFindNext) btnFindNext.addEventListener('click', () => triggerFind(true, true));
if (btnFindClose) btnFindClose.addEventListener('click', () => closeFindBar());

if (typeof api.onFindToggle === 'function') {
  api.onFindToggle((opts) => {
    if (opts && opts.open === false) closeFindBar();
    else openFindBar();
  });
}
if (typeof api.onFindResult === 'function') {
  api.onFindResult((res) => {
    if (!findBar || findBar.classList.contains('hidden')) return;
    if (!findInput.value) {
      findCount.textContent = '';
      return;
    }
    const total = Number(res && res.matches) || 0;
    const active = Number(res && res.activeMatchOrdinal) || 0;
    findCount.textContent = total > 0 ? `${active}/${total}` : '无匹配';
  });
}

/** 在安全确认卡中绘制按 Retina DPR 缩放的高清局部截屏缩略图与醒目红色十字准星 */
function renderConfirmPreview(preview) {
  if (!confirmPreviewWrap || !confirmPreviewCanvas) return;
  if (!preview || !preview.dataUrl) {
    confirmPreviewWrap.classList.add('hidden');
    return;
  }
  const img = new Image();
  img.onload = () => {
    const dpr = Math.max(1, Math.min(3, Number(window.devicePixelRatio) || 1));
    const cssW = Math.max(240, Math.round(confirmPreviewCanvas.clientWidth || 340));
    const cssH = 120;
    confirmPreviewCanvas.width = Math.round(cssW * dpr);
    confirmPreviewCanvas.height = Math.round(cssH * dpr);
    const ctx = confirmPreviewCanvas.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.clearRect(0, 0, cssW, cssH);

    const iw = img.naturalWidth || img.width;
    const ih = img.naturalHeight || img.height;
    const hasPt = Number.isFinite(preview.normX) && Number.isFinite(preview.normY);
    let sx = 0;
    let sy = 0;
    let sw = iw;
    let sh = ih;
    if (hasPt) {
      // 以目标点击点为中心裁取约 48% 宽度的清晰局部视口，同时保留周边上下文
      sw = Math.min(iw, Math.max(320, Math.round(iw * 0.48)));
      sh = Math.min(ih, Math.round((sw * cssH) / cssW));
      const cx = preview.normX * iw;
      const cy = preview.normY * ih;
      sx = Math.max(0, Math.min(iw - sw, Math.round(cx - sw / 2)));
      sy = Math.max(0, Math.min(ih - sh, Math.round(cy - sh / 2)));
    }
    ctx.drawImage(img, sx, sy, sw, sh, 0, 0, cssW, cssH);

    if (hasPt) {
      const px = ((preview.normX * iw - sx) / sw) * cssW;
      const py = ((preview.normY * ih - sy) / sh) * cssH;
      ctx.save();
      ctx.beginPath();
      ctx.arc(px, py, 13, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(220, 38, 38, 0.22)';
      ctx.fill();
      ctx.lineWidth = 2;
      ctx.strokeStyle = '#ef4444';
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(px - 18, py);
      ctx.lineTo(px + 18, py);
      ctx.moveTo(px, py - 18);
      ctx.lineTo(px, py + 18);
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 2.4;
      ctx.stroke();
      ctx.strokeStyle = '#ef4444';
      ctx.lineWidth = 1.4;
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(px, py, 3, 0, Math.PI * 2);
      ctx.fillStyle = '#ef4444';
      ctx.fill();
      ctx.restore();
      const lx = preview.logicalWidth ? Math.round(preview.normX * preview.logicalWidth) : Math.round(preview.normX * 1000);
      const ly = preview.logicalHeight ? Math.round(preview.normY * preview.logicalHeight) : Math.round(preview.normY * 1000);
      confirmPreviewCaption.textContent = `红圈标注预计操作位置（屏幕坐标约 ${lx}, ${ly}）`;
    } else {
      confirmPreviewCaption.textContent = '当前桌面画面预览';
    }
    confirmPreviewWrap.classList.remove('hidden');
  };
  img.onerror = () => confirmPreviewWrap.classList.add('hidden');
  img.src = preview.dataUrl;
}

api.onStateChanged((state) => applyState(state));
api.onToast(({ message, level }) => showToast(message, level));

function summarizeArgs(args) {
  const clean = { ...(args || {}) };
  delete clean.intent;
  delete clean.safety_decision;
  if (typeof clean.text === 'string' && clean.text.length > 120) {
    clean.text = `${clean.text.slice(0, 120)}…（共 ${args.text.length} 字）`;
  }
  return JSON.stringify(clean);
}

const STATUS_TEXT = {
  completed: ['已完成', 'status-ok', 'success'],
  limit_reached: ['达到轮数上限', 'status-running', 'warn'],
  stopped: ['已停止', '', 'info'],
  blocked: ['被安全策略拦截', 'status-error', 'error'],
  error: ['出错', 'status-error', 'error'],
};

api.onComputerUseEvent((ev) => {
  if (!ev) return;
  switch (ev.type) {
    case 'status':
      appendLog('info', '状态更新', ev.message);
      break;
    case 'log':
      appendLog(ev.level || 'info', '执行日志', ev.message);
      break;
    case 'progress':
      setStatusBadge(`运行中 · 第 ${ev.turn}/${ev.turnLimit} 轮`, 'status-running');
      break;
    case 'model_text':
      appendLog('model', `第 ${ev.turn} 轮 · Gemini 回复`, ev.text);
      break;
    case 'action': {
      const call = `${ev.name}(${summarizeArgs(ev.args)})`;
      appendLog('action', `第 ${ev.turn} 轮 · 执行动作`, ev.intent ? `${ev.intent}\n动作: ${call}` : call);
      break;
    }
    case 'action_done':
      if (!ev.ok) appendLog('error', `动作失败 · ${ev.name}`, ev.error || '未知错误');
      break;
    case 'confirmation_required':
      setStatusBadge('等待你确认', 'status-running');
      confirmReason.textContent = ev.reason || '请确认是否允许此桌面操作';
      if (confirmIntent) {
        if (ev.intent) {
          confirmIntent.textContent = `计划动作：${ev.intent}`;
          confirmIntent.classList.remove('hidden');
        } else {
          confirmIntent.textContent = '';
          confirmIntent.classList.add('hidden');
        }
      }
      if (confirmRawDetails) confirmRawDetails.open = false;
      confirmDetail.textContent = `${ev.name} ${summarizeArgs(ev.args)}`;
      renderConfirmPreview(ev.preview || null);
      confirmCard.classList.remove('hidden');
      confirmCard.scrollIntoView({ block: 'nearest' });
      // 安全默认焦点落在「拒绝并停止」，防止回车误放行敏感操作
      requestAnimationFrame(() => btnConfirmDeny.focus());
      break;
    case 'finished': {
      confirmCard.classList.add('hidden');
      if (confirmPreviewWrap) confirmPreviewWrap.classList.add('hidden');
      const [label, cls, kind] = STATUS_TEXT[ev.status] || ['已结束', '', 'info'];
      finishedStatus = ev.status;
      appendLog(kind, `任务结束（${label}）`, ev.message || '');
      setStatusBadge(label, cls);
      btnCuResume.classList.toggle('hidden', !ev.canResume);
      cuContinueWrap.classList.toggle('hidden', !ev.canContinue);
      break;
    }
    default:
      break;
  }
});

(async () => {
  applyState(await api.getState());
  refreshPermissions();
})();
