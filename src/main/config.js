'use strict';

const fs = require('fs');
const path = require('path');
const { normalizeLoginMode } = require('./browser-identity');

const DEFAULT_MODEL = 'gemini-4-hydrogen';

const DEFAULT_CONFIG = Object.freeze({
  toggleShortcut: 'Alt+Space',
  screenshotShortcut: 'Alt+Shift+S',
  clipboardShortcut: 'Alt+Shift+V',
  stopComputerUseShortcut: 'CommandOrControl+Shift+Escape',
  alwaysOnTop: false,
  theme: 'system', // 'system' | 'light' | 'dark'
  sidebarFont: 'match', // 'match' 与对话区一致 | 'smaller' 小一号 | 'custom' 滑块自定义 | 'off' Gemini 原样
  sidebarFontSize: 14, // 侧边栏自定义字号 (10..24 px，步长 0.5)
  sidebarWidth: null, // 侧边栏自定义宽度 (null 为默认，196..600 px 兼顾窄栏与顶栏 Logo/图标防重叠)
  sidebarSelectedBold: false, // 侧边栏选中的对话是否加粗
  archivedConversations: Object.freeze([]), // 本地已归档对话标识列表（id:<chatId>）
  archivedConversationTitleHashes: Object.freeze({}), // 已归档对话 ID → 标题哈希映射（脱敏存储，绝不明文落盘）
  showArchivedConversations: false, // 侧边栏筛选菜单「归档」开关状态
  antigravityFont: true, // 对话框与左侧栏统一使用 Antigravity 同款系统字体与渲染
  hideDownloadAppPromo: true, // 隐藏网页内「下载应用」推广按钮
  nativeAccountPopover: true, // 用本地原生扁平弹层替代网页慢加载菜单
  keepAliveInBackground: false, // 后台不休眠：关闭 Gemini 网页视图后台节流，久置唤起更快（默认关闭以兼顾笔记本续航）
  pageZoom: 1, // Gemini 页面缩放倍数 (0.5..2.0)
  loginMode: 'native', // 'native' | 'firefox'
  proxyMode: 'system', // 'system' | 'custom' | 'direct'
  proxyUrl: '',
  apiKey: '',
  model: DEFAULT_MODEL,
  maxTurns: 20,
  stepConfirm: false,
  hideDuringAction: true,
  promptInjectionDetection: true,
  windowBounds: Object.freeze({
    width: 1140,
    height: 780,
  }),
});

/**
 * 官方 Computer Use 文档（2026-11）列出的支持模型。
 * 设置页允许手动输入其他模型 ID，这里只是下拉建议。
 */
const SUPPORTED_MODELS = Object.freeze([
  'gemini-4-hydrogen',
  'gemini-4-argon',
  'gemini-4-carbon',
  'gemini-3.8-flash',
  'gemini-3.5-flash-lite',
]);

const THEMES = Object.freeze(['system', 'light', 'dark']);
const SIDEBAR_FONT_MODES = Object.freeze(['match', 'smaller', 'custom', 'off']);
const SIDEBAR_FONT_SIZE_RANGE = Object.freeze({ min: 10, max: 24 });
const SIDEBAR_WIDTH_RANGE = Object.freeze({ min: 196, max: 600 });
const PAGE_ZOOM_RANGE = Object.freeze({ min: 0.5, max: 2.0 });
const SHORTCUT_KEYS = ['toggleShortcut', 'screenshotShortcut', 'clipboardShortcut', 'stopComputerUseShortcut'];
const MODEL_ID_RE = /^[a-z0-9][a-z0-9._-]{1,79}$/i;
const ARCHIVE_TITLE_HASH_RE = /^h:[0-9a-f]{32}$/;

function normalizeArchiveTitle(raw) {
  return String(raw || '')
    .replace(/\s+/g, ' ')
    .replace(/(?:…|\.{3,})\s*$/, '')
    .trim()
    .toLowerCase();
}

/** 128-bit 不可逆标题哈希（零外部依赖，主进程与沙箱 preload 输出完全一致） */
function hashArchiveTitle(raw) {
  const s = String(raw || '').trim();
  if (ARCHIVE_TITLE_HASH_RE.test(s)) return s;
  const norm = normalizeArchiveTitle(s);
  if (norm.length < 2) return '';
  const MASK = 0xffffffffffffffffn;
  const PRIME = 0x100000001b3n;
  let h1 = 0xcbf29ce484222325n ^ BigInt(norm.length);
  let h2 = 0x84222325cbf29ce4n ^ ((BigInt(norm.length) * 0x9e3779b97f4a7c15n) & MASK);
  for (let i = 0; i < norm.length; i += 1) {
    const code = BigInt(norm.charCodeAt(i));
    h1 = ((h1 ^ (code & 0xffn)) * PRIME) & MASK;
    h1 = ((h1 ^ (code >> 8n)) * PRIME) & MASK;
    h2 = ((h2 ^ ((code >> 8n) ^ 0x5an)) * PRIME) & MASK;
    h2 = ((h2 ^ ((code & 0xffn) ^ 0xa5n)) * PRIME) & MASK;
  }
  return `h:${h1.toString(16).padStart(16, '0')}${h2.toString(16).padStart(16, '0')}`;
}

function sanitizeConfig(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const out = {};

  // 只保留已知字段，避免渲染进程塞入任意键值被持久化
  for (const key of Object.keys(DEFAULT_CONFIG)) {
    out[key] = Object.prototype.hasOwnProperty.call(src, key) ? src[key] : DEFAULT_CONFIG[key];
  }

  out.proxyMode = ['system', 'custom', 'direct'].includes(out.proxyMode) ? out.proxyMode : 'system';
  out.proxyUrl = typeof out.proxyUrl === 'string' ? out.proxyUrl.trim() : '';
  out.loginMode = normalizeLoginMode(out.loginMode);
  out.theme = THEMES.includes(out.theme) ? out.theme : 'system';
  out.sidebarFont = SIDEBAR_FONT_MODES.includes(out.sidebarFont) ? out.sidebarFont : 'match';
  const sbSize = Number(out.sidebarFontSize);
  out.sidebarFontSize = Number.isFinite(sbSize)
    ? Math.round(Math.max(SIDEBAR_FONT_SIZE_RANGE.min, Math.min(SIDEBAR_FONT_SIZE_RANGE.max, sbSize)) * 2) / 2
    : DEFAULT_CONFIG.sidebarFontSize;
  if (out.sidebarWidth === null || out.sidebarWidth === undefined || out.sidebarWidth === '') {
    out.sidebarWidth = null;
  } else {
    const sw = Number(out.sidebarWidth);
    out.sidebarWidth = Number.isFinite(sw)
      ? Math.round(Math.max(SIDEBAR_WIDTH_RANGE.min, Math.min(SIDEBAR_WIDTH_RANGE.max, sw)))
      : null;
  }
  const zoom = Number(out.pageZoom);
  out.pageZoom = Number.isFinite(zoom)
    ? Math.round(Math.max(PAGE_ZOOM_RANGE.min, Math.min(PAGE_ZOOM_RANGE.max, zoom)) * 100) / 100
    : 1;
  out.apiKey = typeof out.apiKey === 'string' ? out.apiKey.trim() : '';

  const model = typeof out.model === 'string' ? out.model.trim() : '';
  out.model = MODEL_ID_RE.test(model) ? model : DEFAULT_MODEL;

  const turns = Number(out.maxTurns);
  out.maxTurns = Number.isFinite(turns) ? Math.max(1, Math.min(50, Math.round(turns))) : DEFAULT_CONFIG.maxTurns;

  out.alwaysOnTop = Boolean(out.alwaysOnTop);
  out.stepConfirm = Boolean(out.stepConfirm);
  out.sidebarSelectedBold = Boolean(out.sidebarSelectedBold);
  out.showArchivedConversations = Boolean(out.showArchivedConversations);
  out.keepAliveInBackground = Boolean(out.keepAliveInBackground);
  if (Array.isArray(out.archivedConversations)) {
    const seen = new Set();
    const cleaned = [];
    for (const item of out.archivedConversations) {
      if (typeof item !== 'string') continue;
      const key = item.trim().slice(0, 160);
      if (!key || seen.has(key)) continue;
      seen.add(key);
      cleaned.push(key);
      if (cleaned.length >= 2000) break;
    }
    out.archivedConversations = cleaned;
  } else {
    out.archivedConversations = [];
  }
  const archivedIdSet = new Set(out.archivedConversations.filter((k) => k.startsWith('id:')));
  const cleanHashes = {};
  const ingestTitleMap = (mapObj) => {
    if (!mapObj || typeof mapObj !== 'object' || Array.isArray(mapObj)) return;
    let count = Object.keys(cleanHashes).length;
    for (const [k, v] of Object.entries(mapObj)) {
      if (count >= 2000) break;
      if (typeof k !== 'string' || typeof v !== 'string') continue;
      const key = k.trim().slice(0, 160);
      if (!key.startsWith('id:') || !archivedIdSet.has(key)) continue;
      const digest = hashArchiveTitle(v);
      if (!digest) continue;
      cleanHashes[key] = digest;
      count += 1;
    }
  };
  // 兼容迁移旧版明文 archivedConversationTitles → 脱敏哈希 archivedConversationTitleHashes
  ingestTitleMap(src.archivedConversationTitles);
  ingestTitleMap(out.archivedConversationTitleHashes);
  out.archivedConversationTitleHashes = cleanHashes;
  out.antigravityFont = out.antigravityFont !== false;
  out.hideDownloadAppPromo = out.hideDownloadAppPromo !== false;
  out.nativeAccountPopover = out.nativeAccountPopover !== false;
  out.hideDuringAction = out.hideDuringAction !== false;
  out.promptInjectionDetection = out.promptInjectionDetection !== false;

  for (const key of SHORTCUT_KEYS) {
    const v = out[key];
    out[key] = typeof v === 'string' && v.trim() ? v.trim() : DEFAULT_CONFIG[key];
  }

  const wb = src.windowBounds && typeof src.windowBounds === 'object' ? src.windowBounds : {};
  const w = Number(wb.width);
  const h = Number(wb.height);
  out.windowBounds = {
    width: Number.isFinite(w) ? Math.max(680, Math.min(3840, Math.round(w))) : DEFAULT_CONFIG.windowBounds.width,
    height: Number.isFinite(h) ? Math.max(500, Math.min(2160, Math.round(h))) : DEFAULT_CONFIG.windowBounds.height,
  };
  if (wb.x !== null && wb.x !== undefined && wb.y !== null && wb.y !== undefined) {
    const x = Number(wb.x);
    const y = Number(wb.y);
    if (Number.isFinite(x) && Number.isFinite(y)) {
      out.windowBounds.x = Math.max(-16384, Math.min(16384, Math.round(x)));
      out.windowBounds.y = Math.max(-16384, Math.min(16384, Math.round(y)));
    }
  }

  return out;
}

/** 构造基于 Electron safeStorage 的密钥加解密适配器（用于将 API Key 加密落盘而非明文保存） */
function createSafeStorageCrypto(safeStorage) {
  return {
    isAvailable() {
      try {
        return Boolean(
          safeStorage
          && typeof safeStorage.isEncryptionAvailable === 'function'
          && safeStorage.isEncryptionAvailable()
          && typeof safeStorage.encryptString === 'function'
          && typeof safeStorage.decryptString === 'function',
        );
      } catch {
        return false;
      }
    },
    encrypt(plain) {
      return `enc:${safeStorage.encryptString(String(plain)).toString('base64')}`;
    },
    decrypt(cipher) {
      const str = String(cipher || '');
      if (!str.startsWith('enc:')) return '';
      const buf = Buffer.from(str.slice(4), 'base64');
      return safeStorage.decryptString(buf);
    },
  };
}

class ConfigStore {
  constructor(userDataDir, options = {}) {
    this.filePath = path.join(userDataDir, 'gemini-intel-config.json');
    this.secretCrypto = options.secretCrypto || null;
    this.config = sanitizeConfig({});
    // 钥匙串拒签或暂时不可用时，保留磁盘原密文，绝不在下次保存（如窗口拖动）时清空用户的 API Key
    this._preservedEncryptedApiKey = '';
    this._apiKeyLocked = false;
    this.saveTimer = null;
    this.load();
  }

  isApiKeyLocked() {
    return Boolean(this._apiKeyLocked && this._preservedEncryptedApiKey);
  }

  _canEncryptSecrets() {
    try {
      return Boolean(this.secretCrypto && typeof this.secretCrypto.isAvailable === 'function' && this.secretCrypto.isAvailable());
    } catch {
      return false;
    }
  }

  load() {
    let shouldMigrateDisk = false;
    this._preservedEncryptedApiKey = '';
    this._apiKeyLocked = false;
    try {
      if (fs.existsSync(this.filePath)) {
        const raw = JSON.parse(fs.readFileSync(this.filePath, 'utf8'));
        const parsed = sanitizeConfig(raw);
        if (raw && typeof raw === 'object' && raw.archivedConversationTitles && Object.keys(raw.archivedConversationTitles).length > 0) {
          // 检测到旧版明文归档标题，自动迁移为不可逆哈希落盘
          shouldMigrateDisk = true;
        }
        if (raw && typeof raw === 'object' && typeof raw.apiKeyEncrypted === 'string' && raw.apiKeyEncrypted.startsWith('enc:')) {
          if (this._canEncryptSecrets()) {
            try {
              parsed.apiKey = String(this.secretCrypto.decrypt(raw.apiKeyEncrypted) || '').trim();
            } catch (err) {
              console.warn('[config] 解密 API Key 失败（钥匙串未授权），已保留原密文防止丢失：', err.message);
              this._preservedEncryptedApiKey = raw.apiKeyEncrypted;
              this._apiKeyLocked = true;
              parsed.apiKey = '';
            }
          } else {
            this._preservedEncryptedApiKey = raw.apiKeyEncrypted;
            this._apiKeyLocked = true;
            parsed.apiKey = '';
          }
        } else if (parsed.apiKey && this._canEncryptSecrets()) {
          // 检测到旧版明文 API Key 且钥匙串加密可用，自动迁移为密文落盘
          shouldMigrateDisk = true;
        }
        this.config = parsed;
      }
    } catch (err) {
      console.error('[config] 读取配置失败，已使用默认值：', err.message);
      this.config = sanitizeConfig({});
    }
    if (shouldMigrateDisk) {
      this.save();
    }
    return this.get();
  }

  get() {
    return {
      ...this.config,
      archivedConversations: [...this.config.archivedConversations],
      archivedConversationTitleHashes: { ...this.config.archivedConversationTitleHashes },
      windowBounds: { ...this.config.windowBounds },
    };
  }

  /**
   * @param {object} patch
   * @param {{ deferSave?: boolean, clearLockedApiKey?: boolean }} [options] deferSave=true 时合并写盘（窗口缩放等高频场景）
   */
  update(patch, options = {}) {
    const p = patch && typeof patch === 'object' ? patch : {};
    if (Object.prototype.hasOwnProperty.call(p, 'apiKey')) {
      const nextKey = typeof p.apiKey === 'string' ? p.apiKey.trim() : '';
      if (nextKey || options.clearLockedApiKey) {
        // 用户输入了新 Key 或显式清除锁定 Key 时，才释放旧密文
        this._preservedEncryptedApiKey = '';
        this._apiKeyLocked = false;
      }
    }
    this.config = sanitizeConfig({
      ...this.config,
      ...p,
      windowBounds: {
        ...this.config.windowBounds,
        ...(p.windowBounds && typeof p.windowBounds === 'object' ? p.windowBounds : {}),
      },
    });
    if (options.deferSave) {
      clearTimeout(this.saveTimer);
      this.saveTimer = setTimeout(() => this.save(), 600);
    } else {
      this.save();
    }
    return this.get();
  }

  flush() {
    if (this.saveTimer) {
      clearTimeout(this.saveTimer);
      this.saveTimer = null;
      this.save();
    }
  }

  save() {
    this.saveTimer = null;
    try {
      fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
      const diskPayload = { ...this.config };
      if (diskPayload.apiKey && this._canEncryptSecrets()) {
        try {
          diskPayload.apiKeyEncrypted = this.secretCrypto.encrypt(diskPayload.apiKey);
          diskPayload.apiKey = '';
          this._preservedEncryptedApiKey = '';
          this._apiKeyLocked = false;
        } catch (err) {
          console.warn('[config] 加密 API Key 失败，回退保存：', err.message);
        }
      } else if (!diskPayload.apiKey && this._preservedEncryptedApiKey) {
        // 钥匙串拒签或暂不可用时，原样写回既有密文，杜绝窗口拖动等常规保存把 Key 永久清空
        diskPayload.apiKeyEncrypted = this._preservedEncryptedApiKey;
        diskPayload.apiKey = '';
      }
      // 先写临时文件再改名，避免写到一半崩溃导致配置损坏
      const tmp = `${this.filePath}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(diskPayload, null, 2), { encoding: 'utf8', mode: 0o600 });
      fs.renameSync(tmp, this.filePath);
      fs.chmodSync(this.filePath, 0o600);
    } catch (err) {
      console.error('[config] 保存配置失败：', err.message);
    }
  }
}

module.exports = {
  THEMES,
  SIDEBAR_FONT_MODES,
  SIDEBAR_FONT_SIZE_RANGE,
  SIDEBAR_WIDTH_RANGE,
  PAGE_ZOOM_RANGE,
  DEFAULT_MODEL,
  DEFAULT_CONFIG,
  SUPPORTED_MODELS,
  ARCHIVE_TITLE_HASH_RE,
  normalizeArchiveTitle,
  hashArchiveTitle,
  sanitizeConfig,
  createSafeStorageCrypto,
  ConfigStore,
};
