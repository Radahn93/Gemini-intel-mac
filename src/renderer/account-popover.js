const api = window.geminiIntel;

const views = {
  account: document.getElementById('view-account'),
  more: document.getElementById('view-more'),
  settings: document.getElementById('view-settings'),
  customize: document.getElementById('view-customize'),
};

const avatarImg = document.getElementById('avatar-img');
const avatarFallback = document.getElementById('avatar-fallback');
const profileName = document.getElementById('profile-name');
const profileEmail = document.getElementById('profile-email');
const profilePlan = document.getElementById('profile-plan');
const themeBtns = [...document.querySelectorAll('[data-theme-strip] [data-theme]')];

function renderTheme(theme) {
  for (const btn of themeBtns) {
    btn.classList.toggle('active', btn.dataset.theme === theme);
  }
}

function setActiveView(mode) {
  const active = views[mode] ? mode : 'account';
  for (const [key, el] of Object.entries(views)) {
    if (el) el.classList.toggle('hidden', key !== active);
  }
}

const shellEl = document.querySelector('.popover-shell');

function syncPopoverHeight() {
  if (!shellEl || typeof api.resizeAccountPopover !== 'function') return;
  const h = Math.ceil(shellEl.scrollHeight || shellEl.getBoundingClientRect().height);
  if (h >= 80 && h <= 760) {
    api.resizeAccountPopover(h).catch(() => {});
  }
}

function renderData(data) {
  if (!data) return;
  const mode = data.mode || 'account';
  setActiveView(mode);

  if (mode === 'account') {
    const p = data.profile || {};
    const name = p.name || 'Google 账号';
    profileName.textContent = name;
    profileEmail.textContent = p.email || '已登录 Gemini 桌面版';
    if (p.plan) {
      profilePlan.textContent = p.plan;
      profilePlan.classList.remove('hidden');
    } else {
      profilePlan.classList.add('hidden');
    }
    if (p.avatarUrl) {
      avatarImg.src = p.avatarUrl;
      avatarImg.classList.remove('hidden');
      avatarFallback.classList.add('hidden');
    } else {
      avatarImg.classList.add('hidden');
      avatarFallback.textContent = name.trim().slice(0, 1).toUpperCase() || 'G';
      avatarFallback.classList.remove('hidden');
    }
  }
  if (data.theme) renderTheme(data.theme);
  if (data.theme === 'dark' || data.theme === 'light') {
    document.documentElement.dataset.tone = data.theme;
  } else if (typeof data.dark === 'boolean') {
    document.documentElement.dataset.tone = data.dark ? 'dark' : 'light';
  } else {
    delete document.documentElement.dataset.tone;
  }
  // 渲染完成后按真实 scrollHeight 动态调整浮层高度，避免写死高度在不同系统字号下裁切或留白
  requestAnimationFrame(syncPopoverHeight);
}

themeBtns.forEach((btn) => {
  btn.addEventListener('click', async () => {
    renderTheme(btn.dataset.theme);
    if (btn.dataset.theme === 'dark' || btn.dataset.theme === 'light') {
      document.documentElement.dataset.tone = btn.dataset.theme;
    } else {
      delete document.documentElement.dataset.tone;
    }
    await api.setTheme(btn.dataset.theme);
  });
});

document.querySelectorAll('[data-action]').forEach((btn) => {
  btn.addEventListener('click', () => {
    api.accountPopoverAction(btn.dataset.action);
  });
});

window.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    api.accountPopoverAction('close');
  }
});

api.onAccountPopoverData((data) => renderData(data));
