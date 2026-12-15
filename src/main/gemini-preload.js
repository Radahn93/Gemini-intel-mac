'use strict';

/**
 * Gemini 网页的 preload（运行在隔离世界，网页脚本看不到它，也不向网页暴露任何 API）。
 * 职责：
 *  1. 采样页面实际背景色与精确侧边栏色界位置，实现顶部工具栏与侧边栏 1px 建筑分界线 0px 错位对齐；
 *  2. 统一对话区与左侧栏的字体和渲染方式，与 Antigravity macOS 客户端一致（SF Pro + 苹方 + 抗锯齿）；
 *  3. 对话区内容独立缩放（50%–200%），左侧边栏始终保持 100% 原始尺寸与精确像素字号；
 *  4. 将「回到首页」图标嵌入左侧栏「搜索」图标左侧（与「搜索—关闭边栏」等距，关闭边栏时自动隐藏）；
 *  5. 精准隐藏「下载应用」推广按钮，并将账号卡片与「更多 / 设置」浮层转为 0ms 本地原生扁平弹层。
 */

const ICON_HINT_RE = /symbol|material|icon|glyph|ligature/i;
const ICON_LIGATURE_TOKEN_RE = /^[a-z][a-z0-9_]{1,35}$/;
const ARCHIVE_TITLE_HASH_RE = /^h:[0-9a-f]{32}$/;
const ICON_ELEMENT_SELECTORS = Object.freeze([
  'mat-icon',
  'bard-icon',
  'gds-icon',
  'gem-icon',
  'gm-icon',
  'svg',
  '.mat-icon',
  '.mat-ligature-font',
  '.google-symbols',
  '.lumi-symbols',
  '.symbol',
  '[class*="google-symbols" i]',
  '[class*="google-material-icons" i]',
  '[class*="material-symbols" i]',
  '[class*="material-icons" i]',
  '[class*="gds-icon" i]',
  '[class*="ligature" i]',
  '[fonticon]',
  '[data-mat-icon-name]',
  '[data-mat-icon-type="font"]',
  '[data-icon]',
  '[role="img"]',
  '[mat-icon-button]',
  '.mat-mdc-icon-button',
  '.mdc-icon-button',
  '.mat-icon-button',
  '[data-gi-icon="1"]',
]);
const ICON_DESCENDANT_CONTAINERS = Object.freeze([
  'mat-icon',
  'bard-icon',
  'gds-icon',
  'gem-icon',
  'gm-icon',
  'svg',
  '.mat-icon',
  '.google-symbols',
  '.lumi-symbols',
  '[fonticon]',
  '[data-mat-icon-name]',
  '[role="img"]',
  '[mat-icon-button]',
  '.mat-mdc-icon-button',
  '.mdc-icon-button',
  '.mat-icon-button',
  '[data-gi-icon="1"]',
]);
const ICON_FONT_QUERY_SEL = ICON_ELEMENT_SELECTORS
  .filter((s) => s !== 'svg' && s !== '[role="img"]' && !s.includes('icon-button'))
  .join(', ');
const ICON_ANY_QUERY_SEL = `${ICON_FONT_QUERY_SEL}, svg`;
const STYLE_ID = 'gi-custom-style';
const HOME_BTN_ATTR = 'data-gi-home-btn';
const MOVED_BTN_ATTR = 'data-gi-moved-btn';
const ARCHIVE_MENU_ITEM_ATTR = 'data-gi-archive-item';
const ARCHIVE_FILTER_ROW_ATTR = 'data-gi-archive-filter-row';
const SEARCH_ARCHIVED_ATTR = 'data-gi-search-archived';
// 左侧栏调节上下限（px）：下限 196px 保证「搜索 / 关闭边栏」永不与 Gemini Logo 重叠，上限 600px 与 Antigravity 一致
const SIDEBAR_WIDTH_MIN = 196;
const SIDEBAR_WIDTH_MAX = 600;
const MAIN_PANE_MIN_WIDTH = 360;

const DOWNLOAD_PROMO_LABELS = new Set([
  '下载应用', '获取应用', '安装应用', '下载桌面应用', '下载 gemini 应用', '获取 gemini 应用', '下载 gemini 桌面版', '下载 gemini', '下载客户端',
  '下載應用程式', '下載應用', '取得應用程式',
  'download app', 'get app', 'get the app', 'install app', 'download desktop app', 'download gemini app', 'get gemini app', 'download gemini',
]);

const DOWNLOAD_PROMO_URL_RE = /gemini\.google\.com\/(?:download|app-download|desktop)|dl\.google\.com\/.*gemini/i;
const DOWNLOAD_PROMO_TESTID_RE = /(?:download|get|install)[_-]?(?:desktop[_-]?)?app|app[_-]?download[_-]?promo/i;
// 兼容常见单字与任意 snake_case / 带数字的 Material 图标连字前缀（如 download_2 / download_for_offline / save_alt / browser_updated），避免误删正常英文词
const ICON_LIGATURE_PREFIX_RE = /^(?:(?:download|get_app|install_desktop|vertical_align_bottom|file_download|system_update_alt|more_horiz|more_vert|settings|tune)|[a-z]+_[a-z0-9_]+|[a-z]+\d+)\s+/i;

const ACCOUNT_TRIGGER_LABEL_RE = /google\s*(?:账号|帳號|account|账户|帳戶)|account\s*switcher|切换账号|管理.*账号/i;
const ACCOUNT_TRIGGER_HREF_RE = /accounts\.google\.com\/SignOutOptions|myaccount\.google\.com/i;
const EMAIL_RE = /[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/i;
const PLAN_RE = /\b(Ultra|Pro|Advanced|Plus|Workspace)\b/i;

const SEARCH_LABEL_RE = /搜索|搜尋|search|查找/i;
const SIDEBAR_TOGGLE_RE = /(?:主菜单|主選單|侧边栏|側邊欄|侧栏|側欄|边栏|邊欄|左侧栏|左側欄|左侧面板|左側面板|导航抽屉|導覽列|导航栏|(?:关闭|收起|展开|打开|显示|隐藏|切换)\s*(?:主)?(?:菜单|選單|边栏|侧边栏|側邊欄|侧栏|側欄|导航|導覽|抽屉|面板)|main\s*menu|side\s*bar|side\s*nav|navigation\s*(?:drawer|menu|rail)|(?:toggle|open|close|collapse|expand|hide|show)\s+(?:the\s+)?(?:main\s*menu|side\s*bar|side\s*nav|left\s*panel|nav(?:igation)?(?:\s*(?:menu|drawer|panel|bar))?|drawer)|メインメニュー|サイドバー)/i;
const SIDEBAR_TOGGLE_TESTID_RE = /(?:side[-_]?nav|sidebar|nav[-_]?drawer|left[-_]?panel)[-_]?(?:menu|toggle|collapse|expand|sparkle|button|btn)|(?:toggle|collapse|expand|open|close)[-_]?(?:side[-_]?nav|sidebar|nav[-_]?drawer|left[-_]?panel)|main[-_]?menu[-_]?(?:button|btn|toggle)/i;
const SIDEBAR_TOGGLE_ICONS = new Set([
  'side_nav', 'side_nav_expand', 'side_nav_collapse',
  'menu', 'menu_open', 'dock_to_right', 'dock_to_left',
  'left_panel_close', 'left_panel_open', 'side_navigation',
  'right_panel_open', 'right_panel_close', 'view_sidebar',
  'thumbnail_bar', 'splitscreen_left', 'chrome_reader_mode',
  'panel_left', 'sidebar',
]);
const NEW_CHAT_OR_NAV_RE = /新对话|新聊天|新会话|临时对话|发起.{0,4}对话|开启.{0,4}对话|回到首页|首页|new\s*chat|temp(?:orary)?\s*chat|start\s*new|edit_square|edit_note|maps_ugc|chat_add_on|add_comment|compose|new[-_]chat|gemini_chat|\blogo\b|\bbrand\b|\bhome\b/i;
const NON_TOGGLE_MENU_RE = /对话.{0,4}菜单|更多选项|更多操作|操作菜单|分享|固定|置顶|重命名|删除|归档|筛选|过滤|账号|模型|版本|设置|帮助|反馈|笔记本|全部|more_vert|more_horiz|filter_list|filter_alt|keyboard_arrow_down|keyboard_arrow_up|\btune\b|\bsettings\b|\baccount\b|\bshare\b|\bdelete\b|\bedit\b|\bkeep\b|push_pin/i;
const FORBIDDEN_TOGGLE_ANCESTOR_SEL = 'expandable-section, .expandable-section-header-row, conversations-list, mat-nav-list, mat-action-list, chat-window, input-container, bard-input-container, top-bar-actions, .cdk-overlay-pane';
const CLOSE_SIDENAV_BTN_SEL = '.sidenav-header-buttons .close-sidenav-button button:not([disabled]), gem-icon-button.close-sidenav-button button:not([disabled])';
const OPEN_SIDENAV_BTN_SEL = 'side-nav-sparkle-button button[data-test-id="side-nav-sparkle-button"]:not([disabled]), chat-app-side-nav-menu-button button:not([disabled])';
const EXPANDED_SEARCH_BTN_SEL = '.sidenav-header-buttons .search-button button:not([disabled]), gem-icon-button.search-button button:not([disabled])';
const MORE_MENU_LABELS = new Set(['更多', 'more', 'more options', '更多选项', '更多選項', 'その他', 'さらに表示']);
const SETTINGS_MENU_LABELS = new Set(['设置和帮助', '设置与帮助', '設定和說明', '設定與說明', '設定とヘルプ', 'settings and help', 'settings & help', '设置', '设定', '設定', 'settings']);
const CUSTOMIZE_MENU_LABELS = new Set(['自定义', '自訂', 'カスタマイズ', 'customize', 'personalize', '个性化', '個人化']);

const ANTIGRAVITY_UI_FONT = '-apple-system, BlinkMacSystemFont, "SF Pro Text", "PingFang SC", "Hiragino Sans GB", "Helvetica Neue", sans-serif';
const ANTIGRAVITY_MONO_FONT = '"SF Mono", ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, "PingFang SC", monospace';

function parseRgb(value) {
  const m = /rgba?\(([^)]+)\)/i.exec(String(value || ''));
  if (!m) return null;
  const parts = m[1].split(/[\s,/]+/).filter(Boolean).map(Number);
  if (parts.length < 3 || parts.slice(0, 3).some((n) => !Number.isFinite(n))) return null;
  return { r: parts[0], g: parts[1], b: parts[2], a: parts.length > 3 && Number.isFinite(parts[3]) ? parts[3] : 1 };
}

function toRgbString(c) {
  return `rgb(${Math.round(c.r)}, ${Math.round(c.g)}, ${Math.round(c.b)})`;
}

/** 相对亮度（0 黑 ~ 1 白） */
function luminance(c) {
  const lin = (v) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * lin(c.r) + 0.7152 * lin(c.g) + 0.0722 * lin(c.b);
}

function mostCommon(values) {
  const counts = new Map();
  let best = null;
  let bestCount = 0;
  for (const v of values) {
    if (v === null || v === undefined) continue;
    const n = (counts.get(v) || 0) + 1;
    counts.set(v, n);
    if (n > bestCount) {
      best = v;
      bestCount = n;
    }
  }
  return best;
}

/** 侧边栏缩放系数。mode: 'match' 与对话区一致 | 'smaller' 比对话区小 1px | 'off' | 'custom' */
function sidebarScale(mode, chatSize, itemSize) {
  if (mode === 'off' || mode === 'custom' || !(chatSize > 0) || !(itemSize > 0)) return 1;
  const target = mode === 'smaller' ? chatSize - 1 : chatSize;
  const k = target / itemSize;
  if (Math.abs(k - 1) < 0.02) return 1;
  return Math.max(0.8, Math.min(1.5, k));
}

/** 只放大「小字」：原本就不小于对话区字号的保持不变 */
function scaledSize(original, k, chatSize) {
  if (k === 1 || original >= chatSize - 0.25) return original;
  return Math.round(original * k * 2) / 2;
}

/** Antigravity 客户端风格分界线颜色：冷中性低对比度 1px 细线 */
function antigravityDividerColor(isDark) {
  return isDark ? 'rgba(255, 255, 255, 0.09)' : 'rgba(15, 23, 42, 0.09)';
}

/**
 * 计算与主窗口工具栏分界线完全重合的页面内 CSS 像素位置和线宽。
 * 主窗口工具栏分界线位于窗口物理坐标 [windowSideWidth - 1, windowSideWidth]；
 * 换算回 zoom 缩放后的 WebContents CSS 坐标：(windowSideWidth - 1) / zoom，线宽 1 / zoom。
 */
function alignedDividerGeometry(windowSideWidth, zoom = 1) {
  const z = Number(zoom) > 0 ? Number(zoom) : 1;
  const w = Number(windowSideWidth) || 0;
  return {
    leftPx: (w - 1) / z,
    widthPx: 1 / z,
  };
}

function normalizeControlLabel(raw) {
  let s = String(raw || '').replace(/\s+/g, ' ').trim();
  while (ICON_LIGATURE_PREFIX_RE.test(s)) {
    s = s.replace(ICON_LIGATURE_PREFIX_RE, '').trim();
  }
  return s.toLowerCase();
}

function isDownloadAppPromo({ text = '', cleanText = '', ariaLabel = '', title = '', href = '', testId = '' } = {}) {
  for (const candidate of [cleanText, text, ariaLabel, title]) {
    const plain = String(candidate || '').replace(/\s+/g, ' ').trim().toLowerCase();
    if (plain && DOWNLOAD_PROMO_LABELS.has(plain)) return true;
    const norm = normalizeControlLabel(candidate);
    if (norm && DOWNLOAD_PROMO_LABELS.has(norm)) return true;
  }
  if (href && DOWNLOAD_PROMO_URL_RE.test(String(href))) return true;
  if (testId && DOWNLOAD_PROMO_TESTID_RE.test(String(testId))) return true;
  return false;
}

function isAccountTrigger({ ariaLabel = '', title = '', href = '', hasAvatarImg = false, inSidebarFooter = false, text = '' } = {}) {
  if (href && ACCOUNT_TRIGGER_HREF_RE.test(String(href))) return true;
  if (ACCOUNT_TRIGGER_LABEL_RE.test(String(ariaLabel)) || ACCOUNT_TRIGGER_LABEL_RE.test(String(title))) return true;
  if (hasAvatarImg && inSidebarFooter && String(text || '').trim().length <= 60) return true;
  return false;
}

/**
 * 分类左侧栏中会打开慢加载网页浮层的菜单触发器：
 *  - 'more': 「更多 / More」（要求带可见文字，避免误劫持对话行内纯图标 ⋮ 按钮）
 *  - 'settings': 「设置 / 设置和帮助 / Settings」或 settings 图标触发器
 *  - 'customize': 带有菜单弹层标记（aria-haspopup / aria-expanded）的「自定义」
 */
function classifySidebarPopoverTrigger({
  text = '',
  cleanText = null,
  ariaLabel = '',
  title = '',
  iconText = '',
  inSidebar = false,
  hasPopup = false,
  inConversationRow = false,
} = {}) {
  if (!inSidebar || inConversationRow) return null;
  const visibleRaw = cleanText !== null && cleanText !== undefined ? cleanText : text;
  const visibleNorm = normalizeControlLabel(visibleRaw);
  const icon = String(iconText || '').trim().toLowerCase();

  // 对话行内常见的 more_vert 绝不是侧栏「更多」菜单
  if (icon === 'more_vert') return null;

  for (const candidate of [visibleRaw, ariaLabel, title]) {
    const plain = String(candidate || '').replace(/\s+/g, ' ').trim().toLowerCase();
    const norm = normalizeControlLabel(candidate);
    if ((plain && SETTINGS_MENU_LABELS.has(plain)) || (norm && SETTINGS_MENU_LABELS.has(norm))) return 'settings';
    if (hasPopup && ((plain && CUSTOMIZE_MENU_LABELS.has(plain)) || (norm && CUSTOMIZE_MENU_LABELS.has(norm)))) {
      return 'customize';
    }
  }

  // 「更多 / more options」必须有可见文字（或明确的 more_horiz 图标），绝不匹配无文字的纯 ⋮ 图标按钮
  if (visibleNorm && MORE_MENU_LABELS.has(visibleNorm)) return 'more';
  if (icon === 'more_horiz' && visibleNorm) return 'more';
  if (icon === 'settings' && !visibleNorm) return 'settings';
  return null;
}

/** 判断控件是否为左侧栏「更多 / 设置 / 自定义弹层」菜单触发按钮 */
function isSidebarMoreOrSettingsTrigger(opts = {}) {
  return Boolean(classifySidebarPopoverTrigger(opts));
}

/**
 * 计算嵌入式「回到首页」按钮的像素级精确坐标与防碰撞渐隐透明度：
 * - 按「搜索—关闭边栏」的图标中心距等距排布在「搜索」紧左侧；
 * - 当拉窄侧边栏使首页图标接近左侧 Gemini Logo（logoRight）时，在 14px→2px 间隙区间内平滑渐隐并缩小，
 *   小于等于 2px 或边栏收起时返回 null（彻底隐藏，杜绝与 Logo 重叠）。
 */
function computeHomeButtonLayout(searchRect, toggleRect, sidebarRect, logoRight = null) {
  if (!sidebarRect || sidebarRect.width < 160) return null;
  const sbRight = Number.isFinite(sidebarRect.right) ? sidebarRect.right : (sidebarRect.left + sidebarRect.width);
  const visibleWidth = sbRight - Math.max(0, sidebarRect.left);
  if (visibleWidth < 160) return null;
  if (!searchRect || searchRect.width < 16 || searchRect.height < 16 || searchRect.left < 0) return null;
  const width = searchRect.width;
  const height = searchRect.height;
  const searchCenterX = searchRect.left + width / 2;
  let pitch = width + 8;
  if (toggleRect && toggleRect.width > 0) {
    const toggleCenterX = toggleRect.left + toggleRect.width / 2;
    if (toggleCenterX - searchCenterX >= 18) {
      pitch = toggleCenterX - searchCenterX;
    }
  }
  const left = (searchCenterX - pitch) - width / 2;
  const top = searchRect.top;
  const gap = Math.max(0, searchRect.left - (left + width));
  if (left < Math.max(44, sidebarRect.left + 44)) return null;

  const glyphLeft = left + Math.max(0, (width - 18.5) / 2);
  const safeLogoRight = Number.isFinite(logoRight) ? logoRight : (sidebarRect.left + 102);
  const clearance = glyphLeft - safeLogoRight;
  if (clearance <= 2) return null;
  const opacity = clearance >= 14 ? 1 : Math.round(((clearance - 2) / 12) * 100) / 100;
  return { left, top, width, height, gap, pitch, opacity };
}

/** 使用标准 SVG DOM API 创建首页图标，完全绕开 innerHTML 以兼容 gemini.google.com 的 Trusted Types CSP */
function createHomeSvgElement(doc) {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = doc.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  for (const d of ['M3.75 11.25 12 4.25l8.25 7', 'M6.25 9.75V19.5h4.25v-5.25h3v5.25h4.25V9.75']) {
    const pathEl = doc.createElementNS(ns, 'path');
    pathEl.setAttribute('d', d);
    svg.appendChild(pathEl);
  }
  return svg;
}

/** 使用标准 SVG DOM API 创建归档/取消归档图标（Trusted Types CSP 安全） */
function createArchiveSvgElement(doc, unarchive = false) {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = doc.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  const paths = unarchive
    ? [
      'M4 5.5A1.5 1.5 0 0 1 5.5 4h13A1.5 1.5 0 0 1 20 5.5V8H4V5.5Z',
      'M5.5 8v10.5A1.5 1.5 0 0 0 7 20h10a1.5 1.5 0 0 0 1.5-1.5V8',
      'M12 16.5v-5.5',
      'M9.25 13.5 12 10.75l2.75 2.75',
    ]
    : [
      'M4 5.5A1.5 1.5 0 0 1 5.5 4h13A1.5 1.5 0 0 1 20 5.5V8H4V5.5Z',
      'M5.5 8v10.5A1.5 1.5 0 0 0 7 20h10a1.5 1.5 0 0 0 1.5-1.5V8',
      'M12 11v5.5',
      'M9.25 14 12 16.75 14.75 14',
    ];
  for (const d of paths) {
    const p = doc.createElementNS(ns, 'path');
    p.setAttribute('d', d);
    svg.appendChild(p);
  }
  return svg;
}

/** 提取单条对话的稳定归档标识（仅认稳定对话 ID：URL / jslog / data-id，不再回退为易冲突的 title: 键） */
function extractConversationIdentity({ href = '', jslog = '', dataId = '' } = {}) {
  const urlMatch = /\/(?:app|gem\/[^/]+)\/([a-z0-9_-]{8,})(?:[/?#]|$)/i.exec(String(href || ''));
  if (urlMatch) return `id:${urlMatch[1]}`;
  const cMatch = /\bc_([0-9a-f]{10,})\b/i.exec(`${jslog || ''} ${dataId || ''}`);
  if (cMatch) return `id:${cMatch[1]}`;
  const rawId = String(dataId || '').trim();
  if (/^[a-z0-9_-]{8,}$/i.test(rawId)) return `id:${rawId}`;
  return null;
}

/** 判断当前路径是否为 Gemini 独立搜索页（/search 或 /u/0/search） */
function isSearchRoute(pathname) {
  return /\/search(?:\/|$)/i.test(String(pathname || ''));
}

/** 归一化对话标题（用于搜索结果不含 DOM ID 时的无歧义匹配，剥离尾部省略号） */
function normalizeArchiveTitle(raw) {
  return String(raw || '')
    .replace(/\s+/g, ' ')
    .replace(/(?:…|\.{3,})\s*$/, '')
    .trim()
    .toLowerCase();
}

/** 128-bit 不可逆标题哈希（零外部依赖，与 config.js 输出完全一致，避免在本地配置落盘明文对话标题） */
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

/**
 * 从搜索结果项的任意属性字符串集合中提取对话 ID，或直接比对已归档原始 ID 子串（带非字母数字边界）。
 */
function matchArchivedIdInStrings(strings = [], archivedKeySet = new Set()) {
  let explicitId = null;
  const nonEmpty = [];
  for (const raw of strings || []) {
    const s = String(raw || '').trim();
    if (!s) continue;
    nonEmpty.push(s);
    if (!explicitId) {
      const idFromHref = extractConversationIdentity({ href: s });
      if (idFromHref) {
        explicitId = idFromHref;
      } else {
        const idFromJslog = extractConversationIdentity({ jslog: s });
        if (idFromJslog) explicitId = idFromJslog;
      }
    }
  }
  if (explicitId) {
    return {
      hasExplicitId: true,
      idKey: explicitId,
      matched: Boolean(archivedKeySet && archivedKeySet.has(explicitId)),
    };
  }
  if (archivedKeySet && archivedKeySet.size && nonEmpty.length) {
    const joined = nonEmpty.join('\n').toLowerCase();
    for (const key of archivedKeySet) {
      if (typeof key !== 'string' || !key.startsWith('id:')) continue;
      const rawId = key.slice(3).trim().toLowerCase();
      if (rawId.length < 8) continue;
      let idx = joined.indexOf(rawId);
      while (idx !== -1) {
        const prevCh = idx > 0 ? joined[idx - 1] : '';
        const nextCh = idx + rawId.length < joined.length ? joined[idx + rawId.length] : '';
        const leftOk = !prevCh || !/[a-z0-9]/i.test(prevCh) || prevCh === '_';
        const rightOk = !nextCh || !/[a-z0-9]/i.test(nextCh);
        if (leftOk && rightOk) {
          return { hasExplicitId: true, idKey: key, matched: true };
        }
        idx = joined.indexOf(rawId, idx + 1);
      }
    }
  }
  return { hasExplicitId: false, idKey: null, matched: false };
}

/**
 * 判定搜索结果条目是否属于已归档对话：
 * 1. 若 DOM 暴露了明确对话 ID（href / jslog / data-id / 原始 ID），严格仅按 ID 判定，同名不误伤；
 * 2. 若搜索结果 DOM 未暴露任何 ID（纯 Angular 点击事件行），仅用行内主标题元素（绝不比对摘要片段或整行）
 *    的不可逆哈希做无歧义精确匹配（命中已归档标题哈希且不与当前未归档标题冲突）。
 */
function shouldArchiveSearchResult({
  idKey = null,
  hasExplicitId = false,
  matchedByRawId = false,
  candidateTitles = [],
  archivedKeys = new Set(),
  archivedTitles = [],
  archivedTitleHashes = [],
  activeTitles = [],
  activeTitleHashes = [],
} = {}) {
  if (matchedByRawId) return true;
  if (hasExplicitId || idKey) {
    return Boolean(idKey && archivedKeys && archivedKeys.has(idKey));
  }
  const archHashSet = new Set();
  for (const h of archivedTitleHashes || []) {
    const digest = hashArchiveTitle(h);
    if (digest) archHashSet.add(digest);
  }
  for (const t of archivedTitles || []) {
    const digest = hashArchiveTitle(t);
    if (digest) archHashSet.add(digest);
  }
  if (!archHashSet.size) return false;
  const activeHashSet = new Set();
  for (const h of activeTitleHashes || []) {
    const digest = hashArchiveTitle(h);
    if (digest) activeHashSet.add(digest);
  }
  for (const t of activeTitles || []) {
    const digest = hashArchiveTitle(t);
    if (digest) activeHashSet.add(digest);
  }
  for (const cand of candidateTitles || []) {
    const digest = hashArchiveTitle(cand);
    if (!digest) continue;
    if (archHashSet.has(digest) && !activeHashSet.has(digest)) return true;
  }
  return false;
}

/**
 * 解析当前「⋮」菜单归属的目标对话：
 * 若此前点击过的侧栏触发按钮仍处于展开状态（aria-expanded="true"）则命中该行，
 * 否则（如已按 Esc 关闭后再打开顶栏 ⋮）立即回退当前 URL 对应的对话 ID，杜绝跨对话误归档。
 */
function resolveConversationMenuTarget({ lastTarget = null, now = Date.now(), currentPathname = '' } = {}) {
  const fallbackKey = extractConversationIdentity({ href: currentPathname });
  let validLast = null;
  if (lastTarget && (now - (lastTarget.at || 0) < 8000)) {
    const trig = lastTarget.triggerEl || null;
    if (!trig) {
      validLast = lastTarget;
    } else if (trig.isConnected) {
      const hasExpandedAttr = typeof trig.hasAttribute === 'function' ? trig.hasAttribute('aria-expanded') : false;
      const expandedVal = typeof trig.getAttribute === 'function' ? trig.getAttribute('aria-expanded') : null;
      if (expandedVal === 'true' || (!hasExpandedAttr && (now - (lastTarget.at || 0) < 1200))) {
        validLast = lastTarget;
      }
    }
  }
  const primaryKey = (validLast && validLast.primary) || fallbackKey || null;
  const keys = validLast && Array.isArray(validLast.keys) && validLast.keys.length
    ? validLast.keys
    : (fallbackKey ? [fallbackKey] : []);
  return { primaryKey, keys, target: validLast };
}

/** 识别对话项「⋮」操作菜单（优先匹配 Material 图标名，兼容简中 / 繁中 / 英文 / 日文） */
function isConversationActionMenu(itemTexts = [], itemIcons = []) {
  const iconSignals = new Set(['share', 'keep', 'keep_off', 'push_pin', 'edit', 'mark_chat_unread', 'mark_chat_read', 'delete', 'delete_outline', 'delete_forever']);
  const iconHits = new Set();
  for (const raw of itemIcons || []) {
    const ic = String(raw || '').trim().toLowerCase();
    if (iconSignals.has(ic)) iconHits.add(ic);
  }
  if (iconHits.size >= 2) return true;

  const patterns = [
    /分享.*(?:对话|對話)|^分享$|^share\b|^共有/i,
    /^(?:取消)?(?:固定|釘選|ピン留め)$|^(?:un)?pin$/i,
    /^重命名$|^重新命名$|^名前を変更$|^rename$/i,
    /(?:标记|標記)为(?:未|已)(?:读|讀)|未読にする|既読にする|mark as (?:un)?read/i,
    /^删除$|^刪除$|^削除$|^delete$/i,
  ];
  let hits = 0;
  for (const pat of patterns) {
    if (itemTexts.some((t) => pat.test(String(t || '').trim()))) hits += 1;
  }
  return hits >= 2;
}

/** 识别侧边栏顶部「▽ 筛选」菜单（优先匹配结构图标，兼容简中 / 繁中 / 英文 / 日文） */
function isSidebarFilterMenu(itemTexts = [], itemIcons = []) {
  const icons = new Set((itemIcons || []).map((s) => String(s || '').trim().toLowerCase()).filter(Boolean));
  if (icons.has('filter_list') && (icons.has('flag') || icons.has('outlined_flag') || icons.has('progress_activity') || icons.has('pending') || icons.has('circle'))) {
    return true;
  }
  const patterns = [
    /^全部(?:\s*[✓✔])?$|^all(?:\s*[✓✔])?$|^すべて(?:\s*[✓✔])?$/i,
    /^(?:准备就绪|準備就緒|準備完了)(?:\s*[✓✔])?$|^ready(?:\s*[✓✔])?$/i,
    /^(?:需要注意|要確認)(?:\s*[✓✔])?$|^needs?\s+attention(?:\s*[✓✔])?$/i,
    /^(?:进行中|進行中)(?:\s*[✓✔])?$|^in\s+progress(?:\s*[✓✔])?$/i,
  ];
  let hits = 0;
  for (const pat of patterns) {
    if (itemTexts.some((t) => pat.test(String(t || '').trim()))) hits += 1;
  }
  return hits >= 2;
}

/**
 * 按同级原生菜单项的图标中心与文字左缘，反算注入项的精确 padding-left 与 gap，
 * 保证两个菜单中图标中轴与文字左缘与同级项 0px 错位对齐。
 */
function computeMenuAlignmentMetrics({ btnLeft, sampleIconCenterX, sampleTextLeft, iconWidth = 18, scaleX = 1 } = {}) {
  if (!Number.isFinite(btnLeft) || !Number.isFinite(sampleIconCenterX) || !Number.isFinite(sampleTextLeft)) {
    return null;
  }
  const s = Number.isFinite(scaleX) && scaleX > 0.2 && scaleX < 4 ? scaleX : 1;
  const w = Number(iconWidth) > 0 ? Number(iconWidth) : 18;
  const relIconCenter = (sampleIconCenterX - btnLeft) / s;
  const relTextLeft = (sampleTextLeft - btnLeft) / s;
  const paddingLeft = Math.max(0, Math.round((relIconCenter - w / 2) * 2) / 2);
  const gap = Math.max(4, Math.round((relTextLeft - (paddingLeft + w)) * 2) / 2);
  return { paddingLeft, gap, iconWidth: w };
}

/**
 * 计算已归档对话标题右侧渐隐遮罩距离（相对标题元素右缘），
 * 确保任意侧边栏宽度（含最窄 196px）下标题文字都在「已归档」角标左侧平滑淡出，绝不与角标重叠。
 */
function computeArchivedTitleFadeMetrics({
  rowRight,
  titleRight,
  badgeRightOffset = 10,
  badgeWidth = 44,
  gap = 6,
  fadeWidth = 22,
} = {}) {
  const reservedFromRowRight = badgeRightOffset + badgeWidth + gap;
  const insetRight = (Number.isFinite(rowRight) && Number.isFinite(titleRight))
    ? Math.max(0, Math.round((rowRight - titleRight) * 2) / 2)
    : 12;
  const fadeEnd = Math.max(0, Math.round((reservedFromRowRight - insetRight) * 2) / 2);
  const fadeStart = Math.round((fadeEnd + fadeWidth) * 2) / 2;
  return { fadeStart, fadeEnd, insetRight };
}

/**
 * 计算搜索结果行内「已归档」角标的精确右侧偏移与垂直居中坐标：
 * - 若行右侧存在日期文本（如「今天 / 昨天 / 2天 / 2026年12月10日」），将角标置于日期左侧至少 10px 处；
 * - 对常见短日期（如「今天」「2天」）统一按最小列宽 58px 对齐，使多行「已归档」角标垂直成列、清爽整齐；
 * - 对长日期自动向左顺移绝不重叠；若无日期则贴右 14px 显示。
 */
function computeSearchArchiveBadgeMetrics({
  rowRect,
  dateRect = null,
  gap = 10,
  minDateColumnOffset = 58,
  fallbackRight = 14,
} = {}) {
  if (!rowRect || !(rowRect.width > 0) || !(rowRect.height > 0)) {
    return { rightPx: minDateColumnOffset, topPx: null };
  }
  if (dateRect && Number.isFinite(dateRect.left) && Number.isFinite(dateRect.width) && dateRect.width > 0) {
    const offsetFromRight = Math.max(0, rowRect.right - dateRect.left);
    const rightPx = Math.round(Math.max(minDateColumnOffset, offsetFromRight + gap) * 2) / 2;
    const dateCenterY = (dateRect.top + dateRect.height / 2) - rowRect.top;
    const topPx = (Number.isFinite(dateCenterY) && dateCenterY >= 8 && dateCenterY <= rowRect.height - 8)
      ? Math.round(dateCenterY * 2) / 2
      : null;
    return { rightPx, topPx };
  }
  return { rightPx: fallbackRight, topPx: null };
}

/** 识别左侧栏顶部「搜索对话」按钮 */
function isSearchTrigger({ ariaLabel = '', title = '', text = '', iconText = '' } = {}) {
  if (SEARCH_LABEL_RE.test(String(ariaLabel)) || SEARCH_LABEL_RE.test(String(title))) return true;
  const icon = String(iconText || '').trim().toLowerCase();
  if (icon === 'search') return true;
  const t = String(text || '').trim().toLowerCase();
  return t === 'search' || t === '搜索';
}

/** 判断 href 是否为真实页面跳转链接（例如 /app、/gem/... 等，绝非侧边栏开关） */
function hasRealNavigationHref(href) {
  const s = String(href || '').trim();
  return Boolean(s && s !== '#' && !/^javascript:/i.test(s));
}

/** 严格拦截绝不应被识别为「展开/收起侧边栏」的按钮（如 <a href="/"> Logo、发起新对话、折叠会话区 expandable-section、对话菜单等） */
function isDisallowedSidebarToggle({
  tagName = '',
  href = '',
  insideLinkWithHref = false,
  disabled = false,
  ariaLabel = '',
  title = '',
  text = '',
  iconText = '',
  dataTestId = '',
  ownDataTestId = null,
  ariaControls = '',
  ariaHaspopup = '',
  inExpandableSection = false,
} = {}) {
  if (disabled) return true;
  if (inExpandableSection) return true;
  if (String(tagName || '').toUpperCase() === 'A' && hasRealNavigationHref(href)) return true;
  if (insideLinkWithHref) return true;
  if (isSearchTrigger({ ariaLabel, title, text, iconText })) return true;
  // 严格拦截折叠分组按钮（如 aria-controls="sidenav-section-content-chats" / "sidenav-section-content-notebooks"）
  if (/section-content/i.test(String(ariaControls || ''))) return true;

  const effectiveOwnTid = ownDataTestId !== null && ownDataTestId !== undefined ? ownDataTestId : dataTestId;
  const hasExplicitToggleTestId = SIDEBAR_TOGGLE_TESTID_RE.test(String(dataTestId || ''));
  const popup = String(ariaHaspopup || '').trim().toLowerCase();
  if (!hasExplicitToggleTestId && (popup === 'menu' || popup === 'listbox' || popup === 'dialog' || popup === 'true')) {
    return true;
  }

  const selfMeta = `${ariaLabel} ${title} ${text} ${iconText} ${effectiveOwnTid} ${href}`;
  if (NEW_CHAT_OR_NAV_RE.test(selfMeta)) return true;
  const menuMeta = `${ariaLabel} ${title} ${text} ${iconText} ${effectiveOwnTid}`;
  if (!hasExplicitToggleTestId && NON_TOGGLE_MENU_RE.test(menuMeta)) return true;
  return false;
}

/** 识别左侧栏「关闭/打开边栏」按钮（严格匹配官方 close-sidenav-button / side-nav-sparkle-button / side_nav 图标与语义标签，绝不误碰分组折叠按钮） */
function isSidebarToggleTrigger({
  ariaLabel = '',
  title = '',
  text = '',
  iconText = '',
  dataTestId = '',
  ownDataTestId = null,
  ariaControls = '',
  ariaHaspopup = '',
  inExpandableSection = false,
  tagName = '',
  href = '',
  insideLinkWithHref = false,
  disabled = false,
} = {}) {
  if (isDisallowedSidebarToggle({
    tagName, href, insideLinkWithHref, disabled, ariaLabel, title, text, iconText, dataTestId, ownDataTestId, ariaControls, ariaHaspopup, inExpandableSection,
  })) {
    return false;
  }
  if (SIDEBAR_TOGGLE_TESTID_RE.test(String(dataTestId || ''))) return true;
  const icon = String(iconText || '').trim().toLowerCase();
  if (SIDEBAR_TOGGLE_ICONS.has(icon)) return true;
  const label = String(ariaLabel || '').trim();
  const tip = String(title || '').trim();
  return SIDEBAR_TOGGLE_RE.test(label) || SIDEBAR_TOGGLE_RE.test(tip);
}

/** 为侧边栏开关候选按钮打分（仅接受经过明确语义/图标/组件认定的侧栏开关，严格区分展开态关闭按钮与折叠态打开按钮） */
function scoreSidebarToggleCandidate({
  info = {},
  inSidebar = false,
  hostVisible = true,
  wasExpanded = true,
  top = 0,
  left = 0,
  hasMeasuredPos = true,
  maxLeft = 360,
  viewportWidth = 1280,
} = {}) {
  if (isDisallowedSidebarToggle(info)) return -1000;
  let score = 0;
  const dataTestId = String(info.dataTestId || '');
  const icon = String(info.iconText || '').trim().toLowerCase();
  const label = `${info.ariaLabel || ''} ${info.title || ''}`;

  if (SIDEBAR_TOGGLE_TESTID_RE.test(dataTestId)) score += 100;
  if (SIDEBAR_TOGGLE_ICONS.has(icon)) score += 80;
  if (SIDEBAR_TOGGLE_RE.test(label)) score += 60;
  if (score === 0) return -1000;

  score += hostVisible ? 40 : -60;
  if (wasExpanded) {
    if (inSidebar) score += 50;
    if (/关闭|收起|close|collapse|hide/i.test(label) || icon === 'side_nav' || icon === 'left_panel_close' || icon === 'dock_to_right') {
      score += 40;
    }
    if (/打开|展开|open|expand/i.test(label) || icon === 'side_nav_expand') {
      score -= 80;
    }
  } else {
    if (/展开|打开|显示|主菜单|open|expand|show|main\s*menu/i.test(label) || icon === 'side_nav_expand' || icon === 'left_panel_open' || icon === 'dock_to_left' || icon === 'menu') {
      score += 40;
    }
    if (/关闭|收起|close|collapse|hide/i.test(label) || icon === 'side_nav') {
      score -= 80;
    }
  }

  if (hasMeasuredPos && Number.isFinite(top) && Number.isFinite(left)) {
    if (top >= -4 && top < 110 && left >= -4 && left <= maxLeft) score += 20;
    else if (top > 180 || left > viewportWidth * 0.55) score -= 150;
  }
  return score;
}

function parseAccountProfile({ ariaLabel = '', text = '', avatarUrl = '' } = {}) {
  const combined = `${ariaLabel || ''}\n${text || ''}`;
  const emailMatch = EMAIL_RE.exec(combined);
  const email = emailMatch ? emailMatch[0] : '';
  const planMatch = PLAN_RE.exec(combined);
  const plan = planMatch ? planMatch[1] : '';

  let name = '';
  const labelMatch = /(?:Google\s*(?:账号|帳號|Account|账户|帳戶))[:：\s]+([^(\n（]+)/i.exec(String(ariaLabel || ''));
  if (labelMatch) {
    name = labelMatch[1].trim();
  }
  if (!name) {
    const lines = String(text || '')
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter((s) => s && !EMAIL_RE.test(s) && !PLAN_RE.test(s) && s.length <= 40);
    if (lines.length) name = lines[0];
  }
  if (!name && email) name = email.split('@')[0];

  const safeAvatar = /^https:\/\/lh\d*\.googleusercontent\.com\//i.test(String(avatarUrl || ''))
    ? String(avatarUrl)
    : '';
  return { name: name || 'Google 账号', email, plan, avatarUrl: safeAvatar };
}

/**
 * 图标免疫排除选择器：
 * 1. 自身排除覆盖全部 25 类图标标签/类名/属性/icon-button/运行时标记（O(1) 自身匹配）；
 * 2. 后代排除仅对精确图标容器与 icon-button 生效（绝不使用昂贵的 [class*="..."] * 模糊子串祖先回溯），
 *    同时彻底废除曾破坏 <gds-icon><span class="google-symbols">search</span></gds-icon> 的 font-family: inherit !important。
 */
function buildNonIconSelector() {
  const restSelf = ICON_ELEMENT_SELECTORS.filter((s) => s !== 'mat-icon' && s !== 'svg');
  const desc = ICON_DESCENDANT_CONTAINERS.map((s) => `${s} *`);
  return `:not(mat-icon):not(svg):not(${restSelf.join(', ')}):not(${desc.join(', ')})`;
}

/** 判断文本是否为 Material / Google Symbols 图标连字名（如 search / close / more_vert） */
function isIconLigatureToken(raw) {
  const s = String(raw || '').trim();
  return Boolean(s && ICON_LIGATURE_TOKEN_RE.test(s));
}

function stripCssQuotes(raw) {
  const s = String(raw || '').trim();
  if (s.length >= 2 && ((s[0] === '"' && s[s.length - 1] === '"') || (s[0] === "'" && s[s.length - 1] === "'"))) {
    return s.slice(1, -1);
  }
  return s;
}

/** 计算样式中只有带引号的字符串才是伪元素文字；none / normal 等 CSS 关键字绝不是图标连字 */
function cssStringContent(raw) {
  const s = String(raw || '').trim();
  return /^["']/.test(s) ? stripCssQuotes(s) : '';
}

function isIconFontFamily(fontFamily) {
  return ICON_HINT_RE.test(String(fontFamily || ''));
}

/**
 * 运行时自愈探测：若某个短英文连字节点（如 "search"）或 ::before 图标节点被我们的字体规则误覆盖，
 * 临时挂载 data-gi-icon="1" 解除覆盖后读取 Google 原始计算字体；仅当其原生字体确为图标字体
 * （Google Symbols / Material Symbols / Material Icons 等）时永久保留保护，普通英文对话标题零误伤。
 */
function probeAndProtectIconElement(el, getStyle, stopBoundary = null) {
  if (!el || el.nodeType !== 1 || typeof getStyle !== 'function') return null;
  if (el.getAttribute && el.getAttribute('data-gi-icon') === '1') return el;

  const targetText = (el.textContent || '').trim();
  const chain = [el];
  let cur = el.parentElement;
  for (let depth = 0; depth < 2 && cur; depth += 1) {
    if (cur === stopBoundary) break;
    const tag = (cur.tagName || '').toLowerCase();
    if (tag === 'body' || tag === 'html' || tag === 'nav' || tag === 'aside' || tag === 'main') break;
    if (cur.getAttribute && cur.getAttribute('data-gi-sidebar') === '1') break;
    const curText = (cur.textContent || '').trim();
    if (curText !== targetText) break;
    chain.push(cur);
    cur = cur.parentElement;
  }

  const added = [];
  for (const node of chain) {
    if (node.getAttribute && node.getAttribute('data-gi-icon') !== '1') {
      node.setAttribute('data-gi-icon', '1');
      added.push(node);
    }
  }

  let matchedNode = null;
  const keepNodes = new Set();
  try {
    const elStyle = getStyle(el);
    const beforeStyle = getStyle(el, '::before');
    const afterStyle = getStyle(el, '::after');
    const isIcon = isIconFontFamily(elStyle && elStyle.fontFamily)
      || isIconFontFamily(beforeStyle && beforeStyle.fontFamily)
      || isIconFontFamily(afterStyle && afterStyle.fontFamily);
    if (isIcon) {
      matchedNode = el;
      keepNodes.add(el);
      for (let i = chain.length - 1; i >= 0; i -= 1) {
        const node = chain[i];
        const st = getStyle(node);
        const bst = getStyle(node, '::before');
        const ast = getStyle(node, '::after');
        if (isIconFontFamily(st && st.fontFamily)
          || isIconFontFamily(bst && bst.fontFamily)
          || isIconFontFamily(ast && ast.fontFamily)) {
          matchedNode = node;
          keepNodes.add(node);
          break;
        }
      }
    }
  } finally {
    for (const node of added) {
      if (!keepNodes.has(node)) {
        node.removeAttribute('data-gi-icon');
      }
    }
  }
  return matchedNode;
}

function buildSidebarUnboldCss() {
  const nonIcon = buildNonIconSelector();
  return [
    `html[data-gi-unbold="1"] [data-gi-sidebar="1"] :is(a, button, span, div, p, li)${nonIcon} {`,
    '  font-weight: 400 !important;',
    '  font-variation-settings: "wght" 400 !important;',
    '  font-synthesis-weight: none !important;',
    '}',
    // 消除鼠标点击左侧菜单项后残留的生硬网页蓝色焦点框（同时覆盖 Angular Material 的 .mat-mdc-focus-indicator，保留键盘 focus-visible 无障碍支持）
    '[data-gi-sidebar="1"] :is(a, button, [role="button"], [role="listitem"], [role="option"]):focus:not(:focus-visible),',
    '[data-gi-sidebar="1"] :is(a, button, [role="button"], [role="listitem"], [role="option"]):focus:not(:focus-visible)::after,',
    '[data-gi-sidebar="1"] :is(a, button, [role="button"], [role="listitem"], [role="option"]):focus:not(:focus-visible)::before,',
    '[data-gi-sidebar="1"] :focus:not(:focus-visible) .mat-mdc-focus-indicator,',
    '[data-gi-sidebar="1"] :focus:not(:focus-visible) .mat-mdc-focus-indicator::before {',
    '  outline: none !important;',
    '  box-shadow: none !important;',
    '  border-color: transparent !important;',
    '}',
    '[data-gi-sidebar="1"] .mat-ripple-element {',
    '  display: none !important;',
    '}',
  ].join('\n');
}

function buildSidebarCustomSizeCss() {
  const nonIcon = buildNonIconSelector();
  return [
    `html[data-gi-sb-custom="1"] [data-gi-sidebar="1"] :is(a, button, span, p, li)${nonIcon} {`,
    '  font-size: var(--gi-sb-size, 14px) !important;',
    '  line-height: 1.42 !important;',
    '}',
  ].join('\n');
}

function buildAntigravityFontCss() {
  const nonIcon = buildNonIconSelector();
  return [
    'html[data-gi-ag-font="1"] {',
    `  --mat-sys-plain-font: ${ANTIGRAVITY_UI_FONT};`,
    `  --mat-sys-brand-font: ${ANTIGRAVITY_UI_FONT};`,
    `  --mdc-typography-font-family: ${ANTIGRAVITY_UI_FONT};`,
    `  --gm3-sys-typescale-body-large-font: ${ANTIGRAVITY_UI_FONT};`,
    `  --gm3-sys-typescale-body-medium-font: ${ANTIGRAVITY_UI_FONT};`,
    `  --gm3-sys-typescale-body-small-font: ${ANTIGRAVITY_UI_FONT};`,
    `  --gm3-sys-typescale-label-large-font: ${ANTIGRAVITY_UI_FONT};`,
    `  --gm3-sys-typescale-title-medium-font: ${ANTIGRAVITY_UI_FONT};`,
    `  --gm3-sys-typescale-title-large-font: ${ANTIGRAVITY_UI_FONT};`,
    `  --gm3-sys-typescale-headline-small-font: ${ANTIGRAVITY_UI_FONT};`,
    `  font-family: ${ANTIGRAVITY_UI_FONT} !important;`,
    '  -webkit-font-smoothing: antialiased !important;',
    '  -moz-osx-font-smoothing: grayscale !important;',
    '  text-rendering: optimizeLegibility !important;',
    '  font-optical-sizing: auto !important;',
    '}',
    'html[data-gi-ag-font="1"] body,',
    `html[data-gi-ag-font="1"] :is(p, li, h1, h2, h3, h4, h5, h6, blockquote, td, th, dt, dd, input, textarea, select, label, button, a)${nonIcon},`,
    `html[data-gi-ag-font="1"] [data-gi-sidebar="1"] :is(span, div)${nonIcon},`,
    `html[data-gi-ag-font="1"] :is(message-content, user-query, rich-textarea, .markdown) :is(p, li, span, div, strong, em, a, h1, h2, h3, h4)${nonIcon}:not(.katex):not(.katex *) {`,
    `  font-family: ${ANTIGRAVITY_UI_FONT} !important;`,
    '  -webkit-font-smoothing: antialiased !important;',
    '  -moz-osx-font-smoothing: grayscale !important;',
    '}',
    'html[data-gi-ag-font="1"] :is(code, pre, kbd, samp) {',
    `  font-family: ${ANTIGRAVITY_MONO_FONT} !important;`,
    '  -webkit-font-smoothing: antialiased !important;',
    '  -moz-osx-font-smoothing: grayscale !important;',
    '}',
  ].join('\n');
}

function normalizeChatZoom(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return 1;
  return Math.round(Math.max(0.5, Math.min(2.0, n)) * 100) / 100;
}

/**
 * 限制左侧栏拖拽调节范围（与 Antigravity 左侧栏上下限保持一致：170px–600px），
 * 并在窗口较窄时自动保证右侧主对话区保留至少 360px 宽度。
 */
function clampSidebarWidth(rawWidth, viewportWidth = 1440) {
  const n = Number(rawWidth);
  if (!Number.isFinite(n)) return null;
  const vp = Number(viewportWidth);
  const dynamicMax = Number.isFinite(vp) && vp > 0
    ? Math.max(SIDEBAR_WIDTH_MIN, Math.min(SIDEBAR_WIDTH_MAX, Math.floor(vp - MAIN_PANE_MIN_WIDTH)))
    : SIDEBAR_WIDTH_MAX;
  return Math.round(Math.max(SIDEBAR_WIDTH_MIN, Math.min(dynamicMax, n)));
}

function buildSidebarResizeCss() {
  return [
    // 当用户调节了侧边栏宽度（展开态），同步覆盖外层容器、内层等宽包装及主区偏移（兼容 Flex / Material margin-left / Grid）
    'html[data-gi-sb-resized="1"] {',
    '  --bard-sidenav-open-width: var(--gi-sb-width) !important;',
    '  --sidenav-open-width: var(--gi-sb-width) !important;',
    '  --mat-sidenav-container-width: var(--gi-sb-width) !important;',
    '}',
    'html[data-gi-sb-resized="1"] [data-gi-sidebar="1"]:not(.collapsed) {',
    '  width: var(--gi-sb-width) !important;',
    '  min-width: var(--gi-sb-width) !important;',
    '  max-width: var(--gi-sb-width) !important;',
    '  flex-basis: var(--gi-sb-width) !important;',
    '  flex-shrink: 0 !important;',
    '  box-sizing: border-box !important;',
    '  overflow-x: hidden !important;',
    '}',
    'html[data-gi-sb-resized="1"] [data-gi-sb-fill="1"] {',
    '  width: 100% !important;',
    '  min-width: 0 !important;',
    '  max-width: 100% !important;',
    '  box-sizing: border-box !important;',
    '}',
    'html[data-gi-sb-resized="1"] [data-gi-main-shift="margin"] {',
    '  margin-left: var(--gi-sb-width) !important;',
    '}',
    'html[data-gi-sb-resized="1"] [data-gi-main-shift="padding"] {',
    '  padding-left: var(--gi-sb-width) !important;',
    '}',
    'html[data-gi-sb-resized="1"] [data-gi-main-shift="left"] {',
    '  left: var(--gi-sb-width) !important;',
    '}',
    'html[data-gi-sb-resized="1"] [data-gi-grid-host="1"] {',
    '  grid-template-columns: var(--gi-sb-width) minmax(0, 1fr) !important;',
    '}',
    // 拖拽过程中禁用侧栏与主区过渡动画，确保 60fps 零滞后跟手
    'html[data-gi-sb-dragging="1"], html[data-gi-sb-dragging="1"] * {',
    '  cursor: col-resize !important;',
    '  user-select: none !important;',
    '}',
    'html[data-gi-sb-dragging="1"] [data-gi-sidebar="1"],',
    'html[data-gi-sb-dragging="1"] [data-gi-sb-fill="1"],',
    'html[data-gi-sb-dragging="1"] [data-gi-main-shift],',
    'html[data-gi-sb-dragging="1"] [data-gi-grid-host="1"] {',
    '  transition: none !important;',
    '}',
    // Antigravity 同款左侧栏可拖拽分界线（8px 隐形热区 + 居中 1px 细线，悬停/拖拽平滑高亮为 3px 主题蓝条）
    '[data-gi-divider] {',
    '  position: fixed !important;',
    '  top: 0 !important;',
    '  bottom: 0 !important;',
    '  width: 8px !important;',
    '  background: transparent !important;',
    '  z-index: 200 !important;',
    '  cursor: col-resize !important;',
    '  touch-action: none !important;',
    '  user-select: none !important;',
    '}',
    '[data-gi-divider]::before {',
    '  content: "" !important;',
    '  position: absolute !important;',
    '  top: 0 !important;',
    '  bottom: 0 !important;',
    '  left: 3px !important;',
    '  width: 1px !important;',
    '  background: var(--gi-divider-color, rgba(15, 23, 42, 0.09)) !important;',
    '  transition: background-color 0.14s ease 0.08s, width 0.12s ease 0.08s, left 0.12s ease 0.08s !important;',
    '}',
    '[data-gi-divider][data-gi-resizable="1"]:hover::before,',
    '[data-gi-divider][data-gi-dragging="1"]::before {',
    '  left: 2px !important;',
    '  width: 3px !important;',
    '  background: var(--gi-sash-accent, #0b57d0) !important;',
    '}',
    '[data-gi-divider][data-gi-dragging="1"]::before {',
    '  transition: none !important;',
    '}',
    '[data-gi-divider][data-gi-resizable="0"] {',
    '  width: 1px !important;',
    '  pointer-events: none !important;',
    '  cursor: default !important;',
    '}',
    '[data-gi-divider][data-gi-resizable="0"]::before {',
    '  left: 0 !important;',
    '  width: 1px !important;',
    '}',
  ].join('\n');
}

function buildChatOnlyZoomCss() {
  const targets = [
    'infinite-scroller > *',
    '.conversation-container',
    'user-query',
    'model-response',
    'message-content',
    'zero-state',
    'bard-welcome-screen',
    'welcome-screen',
    '.zero-state-container',
    'greeting',
    '.greeting-container',
    '[data-gi-zoom-box="1"]',
  ].join(', ');
  const excludedSelf = [
    '[data-gi-sidebar="1"]', '[data-gi-sidebar="1"] *',
    'input-container', 'input-container *',
    'bard-input-container', 'bard-input-container *',
    'input-area-v2', 'input-area-v2 *',
    '.input-area-container', '.input-area-container *',
    '[class*="input-area"]', '[class*="input-area"] *',
    'rich-textarea', 'rich-textarea *',
    '[role="textbox"][contenteditable="true"]', '[role="textbox"][contenteditable="true"] *',
    'hallucination-disclaimer', 'hallucination-disclaimer *',
    '[class*="disclaimer"]', '[class*="disclaimer"] *',
    'header', 'header *',
    '[role="banner"]', '[role="banner"] *',
    'top-bar-actions', 'top-bar-actions *',
  ].join(', ');
  const excludedDesc = 'input-container, bard-input-container, input-area-v2, .input-area-container, [class*="input-area"], rich-textarea, [role="textbox"][contenteditable="true"], hallucination-disclaimer, [class*="disclaimer"], [data-gi-sidebar="1"]';
  return [
    // 纯 CSS 零延迟仅缩放对话内容（切换/加载新对话在显示结果前即完成缩放渲染，零闪烁跳动），严格排除左侧栏与底部输入框
    `html[data-gi-chat-zoom="1"] :is(${targets}):not(${excludedSelf}):not(:has(${excludedDesc})) {`,
    '  zoom: var(--gi-chat-zoom, 1) !important;',
    '  max-width: 100% !important;',
    '}',
    // 严格禁止任何嵌套叠加缩放（compound zoom）
    `html[data-gi-chat-zoom="1"] :is(${targets}) :is(${targets}) {`,
    '  zoom: 1 !important;',
    '}',
  ].join('\n');
}

function buildDownloadPromoCss() {
  return [
    // 零帧首屏直接隐藏已知「下载应用」推广入口，并覆盖动态标记节点，绝不在启动时闪现
    'html[data-gi-hide-promo="1"] :is(',
    '  [data-gi-download-promo="1"],',
    '  desktop-get-app-button,',
    '  download-app-button,',
    '  desktop-app-promo,',
    '  app-download-promo,',
    '  a[href*="gemini.google.com/download" i],',
    '  a[href*="gemini.google.com/app-download" i],',
    '  a[href*="gemini.google.com/desktop" i],',
    '  [data-test-id*="download-app" i],',
    '  [data-test-id*="download_app" i],',
    '  [data-test-id*="app-download" i],',
    '  [aria-label="下载应用"],',
    '  [aria-label="获取应用"],',
    '  [aria-label="安装应用"],',
    '  [aria-label="下载桌面应用"],',
    '  [aria-label="Download app" i],',
    '  [aria-label="Get app" i],',
    '  [aria-label="Get the app" i],',
    '  [aria-label="Download desktop app" i]',
    ') {',
    '  display: none !important;',
    '  visibility: hidden !important;',
    '  width: 0 !important;',
    '  height: 0 !important;',
    '  margin: 0 !important;',
    '  padding: 0 !important;',
    '  overflow: hidden !important;',
    '  pointer-events: none !important;',
    '}',
  ].join('\n');
}

function buildNativeMenuOverlayCss() {
  return [
    '.cdk-overlay-pane :is(.mat-mdc-menu-panel, .mat-mdc-select-panel, .mat-mdc-dialog-surface) {',
    '  border-radius: 12px !important;',
    '  box-shadow: 0 4px 20px rgba(0, 0, 0, 0.14) !important;',
    '  border: 1px solid rgba(128, 134, 148, 0.2) !important;',
    '  animation: gi-menu-pop 0.1s cubic-bezier(0.22, 1, 0.36, 1) !important;',
    '}',
    '.cdk-overlay-pane .mat-mdc-menu-content {',
    '  padding: 5px !important;',
    '}',
    '.cdk-overlay-pane .mat-mdc-menu-item {',
    '  border-radius: 8px !important;',
    '  min-height: 34px !important;',
    '  transition: background-color 0.1s ease !important;',
    '}',
    '.cdk-overlay-pane .mat-ripple-element {',
    '  display: none !important;',
    '}',
    '@keyframes gi-menu-pop {',
    '  from { opacity: 0; transform: scale(0.98) translateY(-2px); }',
    '  to { opacity: 1; transform: none; }',
    '}',
    // v2.4.3：首页、搜索、关闭/打开侧边栏已迁入 App 顶部栏；0ms 精确隐去展开侧栏顶部的重复搜索与关闭边栏按钮（绝不隐藏折叠态的 side-nav-sparkle-button ✦ 图标与任何会话分组按钮）
    '.sidenav-header-buttons :is(.search-button, .close-sidenav-button) button,',
    `[${MOVED_BTN_ATTR}] {`,
    '  position: fixed !important;',
    '  left: -9999px !important;',
    '  top: -9999px !important;',
    '  width: 1px !important;',
    '  height: 1px !important;',
    '  margin: 0 !important;',
    '  padding: 0 !important;',
    '  opacity: 0 !important;',
    '  overflow: hidden !important;',
    '  pointer-events: none !important;',
    '}',
    // 兼容保留旧版嵌入式首页按钮样式规则
    `[${HOME_BTN_ATTR}="1"] {`,
    '  position: fixed !important;',
    '  z-index: 195 !important;',
    '  display: inline-flex !important;',
    '  align-items: center !important;',
    '  justify-content: center !important;',
    '  padding: 0 !important;',
    '  margin: 0 !important;',
    '  border: none !important;',
    '  background: transparent !important;',
    '  border-radius: 50% !important;',
    '  cursor: pointer !important;',
    '  outline: none !important;',
    '  transition: background-color 0.14s ease, opacity 0.12s ease, transform 0.14s cubic-bezier(0.22, 1, 0.36, 1) !important;',
    '}',
    `html[data-gi-sb-dragging="1"] [${HOME_BTN_ATTR}="1"] {`,
    '  transition: none !important;',
    '}',
    `[${HOME_BTN_ATTR}="1"]:hover {`,
    '  background-color: rgba(128, 134, 148, 0.14) !important;',
    '}',
    `[${HOME_BTN_ATTR}="1"]:active {`,
    '  transform: scale(0.92) !important;',
    '}',
    `[${HOME_BTN_ATTR}="1"] svg {`,
    '  width: 18.5px !important;',
    '  height: 18.5px !important;',
    '  fill: none !important;',
    '  stroke: currentColor !important;',
    '  stroke-width: 1.75 !important;',
    '  stroke-linecap: round !important;',
    '  stroke-linejoin: round !important;',
    '}',
  ].join('\n');
}

function buildArchiveCss() {
  return [
    // 默认在会话列表与搜索结果中隐藏已归档对话；当筛选菜单中打开「归档」开关后显示并附带低调「已归档」标识
    'html:not([data-gi-show-archived="1"]) [data-gi-sidebar="1"] [data-gi-archived="1"],',
    `html:not([data-gi-show-archived="1"]) [${SEARCH_ARCHIVED_ATTR}="1"] {`,
    '  display: none !important;',
    '  visibility: hidden !important;',
    '  pointer-events: none !important;',
    '}',
    `html[data-gi-show-archived="1"] [${SEARCH_ARCHIVED_ATTR}="1"] {`,
    '  opacity: 0.78 !important;',
    '  position: relative !important;',
    '}',
    `html[data-gi-show-archived="1"] [${SEARCH_ARCHIVED_ATTR}="1"]::after {`,
    '  content: "已归档" !important;',
    '  position: absolute !important;',
    '  right: var(--gi-search-badge-right, 62px) !important;',
    '  top: var(--gi-search-badge-top, 50%) !important;',
    '  transform: translateY(-50%) !important;',
    '  z-index: 2 !important;',
    '  font-size: 10.5px !important;',
    '  font-weight: 500 !important;',
    '  line-height: 1 !important;',
    '  letter-spacing: 0.01em !important;',
    '  white-space: nowrap !important;',
    '  padding: 2.5px 6px !important;',
    '  border-radius: 999px !important;',
    '  background: rgba(128, 134, 148, 0.2) !important;',
    '  color: inherit !important;',
    '  pointer-events: none !important;',
    '}',
    // 搜索结果中若标题极长，在「已归档」角标左侧平滑淡出，绝不与角标或日期重叠
    `html[data-gi-show-archived="1"] [${SEARCH_ARCHIVED_ATTR}="1"] [data-gi-search-archived-title="1"] {`,
    '  -webkit-mask-image: linear-gradient(to right, #000 0%, #000 calc(100% - var(--gi-sarch-fade-start, 72px)), transparent calc(100% - var(--gi-sarch-fade-end, 50px)), transparent 100%) !important;',
    '  mask-image: linear-gradient(to right, #000 0%, #000 calc(100% - var(--gi-sarch-fade-start, 72px)), transparent calc(100% - var(--gi-sarch-fade-end, 50px)), transparent 100%) !important;',
    '}',
    'html[data-gi-show-archived="1"] [data-gi-sidebar="1"] [data-gi-archived="1"] {',
    '  opacity: 0.8 !important;',
    '  position: relative !important;',
    '}',
    // 「已归档」角标紧贴行右侧显示，悬停或展开「⋮」菜单时平滑淡出让位给三点按钮，绝不拥挤或跳动
    'html[data-gi-show-archived="1"] [data-gi-sidebar="1"] [data-gi-archived="1"]::after {',
    '  content: "已归档" !important;',
    '  position: absolute !important;',
    '  right: 10px !important;',
    '  top: 50% !important;',
    '  transform: translateY(-50%) !important;',
    '  z-index: 2 !important;',
    '  font-size: 10.5px !important;',
    '  font-weight: 500 !important;',
    '  line-height: 1 !important;',
    '  letter-spacing: 0.01em !important;',
    '  white-space: nowrap !important;',
    '  padding: 2.5px 6px !important;',
    '  border-radius: 999px !important;',
    '  background: rgba(128, 134, 148, 0.2) !important;',
    '  color: inherit !important;',
    '  pointer-events: none !important;',
    '  transition: opacity 0.12s ease, transform 0.12s ease !important;',
    '}',
    'html[data-gi-show-archived="1"] [data-gi-sidebar="1"] [data-gi-archived="1"]:is(:hover, :has(button[aria-expanded="true"]))::after {',
    '  opacity: 0 !important;',
    '  transform: translateY(-50%) scale(0.92) !important;',
    '}',
    // 拖拽收窄侧边栏时，已归档对话标题右侧通过纯 CSS mask-image 平滑渐隐，在「已归档」角标前完全淡出，杜绝文字与角标重叠
    'html[data-gi-show-archived="1"] [data-gi-sidebar="1"] [data-gi-archived="1"]:not(:hover):not(:has(button[aria-expanded="true"])) [data-gi-archived-title="1"] {',
    '  display: block !important;',
    '  flex: 1 1 0% !important;',
    '  min-width: 0 !important;',
    '  max-width: 100% !important;',
    '  overflow: hidden !important;',
    '  white-space: nowrap !important;',
    '  text-overflow: clip !important;',
    '  -webkit-mask-image: linear-gradient(to right, #000 0%, #000 calc(100% - var(--gi-arch-fade-start, 70px)), transparent calc(100% - var(--gi-arch-fade-end, 48px)), transparent 100%) !important;',
    '  mask-image: linear-gradient(to right, #000 0%, #000 calc(100% - var(--gi-arch-fade-start, 70px)), transparent calc(100% - var(--gi-arch-fade-end, 48px)), transparent 100%) !important;',
    '}',
    // 兜底：若未来网页结构取消内层标题节点而直接把文字放在 <a> 内，则为链接预留右侧空间避免文字穿过角标
    'html[data-gi-show-archived="1"] [data-gi-sidebar="1"] [data-gi-archived="1"][data-gi-archived-pad="1"]:not(:hover):not(:has(button[aria-expanded="true"])) a {',
    '  padding-right: 60px !important;',
    '  box-sizing: border-box !important;',
    '}',
    // 对话「⋮」菜单中注入的「归档对话 / 取消归档」按钮（与原生菜单项图标中轴、文字左缘精确对齐）
    `[${ARCHIVE_MENU_ITEM_ATTR}="1"] {`,
    '  width: 100% !important;',
    '  margin: 0 !important;',
    '  display: flex !important;',
    '  align-items: center !important;',
    '  justify-content: flex-start !important;',
    '  gap: 12px !important;',
    '  min-height: 36px !important;',
    '  padding: 0 12px !important;',
    '  border: none !important;',
    '  border-radius: 8px !important;',
    '  background: transparent !important;',
    '  color: inherit !important;',
    '  font-family: inherit !important;',
    '  font-size: 14px !important;',
    '  font-weight: 400 !important;',
    '  text-align: left !important;',
    '  cursor: pointer !important;',
    '  outline: none !important;',
    '  box-sizing: border-box !important;',
    '  transition: background-color 0.1s ease !important;',
    '}',
    `[${ARCHIVE_MENU_ITEM_ATTR}="1"]:hover {`,
    '  background-color: rgba(128, 134, 148, 0.14) !important;',
    '}',
    `[${ARCHIVE_MENU_ITEM_ATTR}="1"] svg {`,
    '  width: 18px !important;',
    '  height: 18px !important;',
    '  flex-shrink: 0 !important;',
    '  fill: none !important;',
    '  stroke: currentColor !important;',
    '  stroke-width: 1.65 !important;',
    '  stroke-linecap: round !important;',
    '  stroke-linejoin: round !important;',
    '}',
    `[${ARCHIVE_FILTER_ROW_ATTR}="1"] svg {`,
    '  width: 16px !important;',
    '  height: 16px !important;',
    '  flex-shrink: 0 !important;',
    '  fill: none !important;',
    '  stroke: currentColor !important;',
    '  stroke-width: 1.7 !important;',
    '  stroke-linecap: round !important;',
    '  stroke-linejoin: round !important;',
    '}',
    // 筛选「▽」菜单底部的「归档」开关行（不插入额外分隔线，行高与行距与上方同级选项保持完全一致）
    `[${ARCHIVE_FILTER_ROW_ATTR}="1"] {`,
    '  width: 100% !important;',
    '  margin: 0 !important;',
    '  display: flex !important;',
    '  align-items: center !important;',
    '  justify-content: flex-start !important;',
    '  gap: 12px !important;',
    '  min-height: 36px !important;',
    '  padding: 0 12px !important;',
    '  border: none !important;',
    '  border-radius: 8px !important;',
    '  background: transparent !important;',
    '  color: inherit !important;',
    '  font-family: inherit !important;',
    '  font-size: 14px !important;',
    '  font-weight: 400 !important;',
    '  text-align: left !important;',
    '  cursor: pointer !important;',
    '  outline: none !important;',
    '  box-sizing: border-box !important;',
    '  transition: background-color 0.1s ease !important;',
    '}',
    `[${ARCHIVE_FILTER_ROW_ATTR}="1"]:hover {`,
    '  background-color: rgba(128, 134, 148, 0.14) !important;',
    '}',
    `[${ARCHIVE_FILTER_ROW_ATTR}="1"] [data-gi-archive-label="1"] {`,
    '  flex: 1 !important;',
    '  display: inline-flex !important;',
    '  align-items: center !important;',
    '  gap: 6px !important;',
    '  white-space: nowrap !important;',
    '}',
    '[data-gi-archive-count="1"] {',
    '  font-size: 11px !important;',
    '  font-variant-numeric: tabular-nums !important;',
    '  padding: 1px 6px !important;',
    '  border-radius: 999px !important;',
    '  background: rgba(128, 134, 148, 0.2) !important;',
    '  opacity: 0.85 !important;',
    '}',
    '[data-gi-archive-count="1"]:empty {',
    '  display: none !important;',
    '}',
    // 扁平化 macOS 拨动开关
    '[data-gi-archive-switch="1"] {',
    '  position: relative !important;',
    '  width: 32px !important;',
    '  height: 18px !important;',
    '  border-radius: 999px !important;',
    '  background: rgba(128, 134, 148, 0.36) !important;',
    '  flex-shrink: 0 !important;',
    '  transition: background-color 0.16s ease !important;',
    '}',
    `[${ARCHIVE_FILTER_ROW_ATTR}="1"][aria-checked="true"] [data-gi-archive-switch="1"] {`,
    '  background: #4c8bf5 !important;',
    '}',
    '[data-gi-archive-knob="1"] {',
    '  position: absolute !important;',
    '  top: 2px !important;',
    '  left: 2px !important;',
    '  width: 14px !important;',
    '  height: 14px !important;',
    '  border-radius: 50% !important;',
    '  background: #ffffff !important;',
    '  transition: transform 0.16s cubic-bezier(0.22, 1, 0.36, 1) !important;',
    '}',
    `[${ARCHIVE_FILTER_ROW_ATTR}="1"][aria-checked="true"] [data-gi-archive-knob="1"] {`,
    '  transform: translateX(14px) !important;',
    '}',
  ].join('\n');
}

function buildInjectedCss() {
  return [
    buildAntigravityFontCss(),
    buildSidebarUnboldCss(),
    buildSidebarCustomSizeCss(),
    buildSidebarResizeCss(),
    buildChatOnlyZoomCss(),
    buildNativeMenuOverlayCss(),
    buildArchiveCss(),
    buildDownloadPromoCss(),
  ].join('\n\n');
}

const api = {
  SIDEBAR_WIDTH_MIN,
  SIDEBAR_WIDTH_MAX,
  MAIN_PANE_MIN_WIDTH,
  parseRgb,
  toRgbString,
  luminance,
  mostCommon,
  sidebarScale,
  scaledSize,
  antigravityDividerColor,
  alignedDividerGeometry,
  clampSidebarWidth,
  normalizeChatZoom,
  normalizeControlLabel,
  isDownloadAppPromo,
  isAccountTrigger,
  classifySidebarPopoverTrigger,
  isSidebarMoreOrSettingsTrigger,
  computeHomeButtonLayout,
  createHomeSvgElement,
  createArchiveSvgElement,
  extractConversationIdentity,
  isSearchRoute,
  normalizeArchiveTitle,
  hashArchiveTitle,
  matchArchivedIdInStrings,
  shouldArchiveSearchResult,
  resolveConversationMenuTarget,
  isConversationActionMenu,
  isSidebarFilterMenu,
  computeMenuAlignmentMetrics,
  computeArchivedTitleFadeMetrics,
  computeSearchArchiveBadgeMetrics,
  isSearchTrigger,
  isSidebarToggleTrigger,
  isDisallowedSidebarToggle,
  scoreSidebarToggleCandidate,
  parseAccountProfile,
  buildSidebarUnboldCss,
  buildSidebarCustomSizeCss,
  buildSidebarResizeCss,
  buildChatOnlyZoomCss,
  buildArchiveCss,
  buildDownloadPromoCss,
  buildAntigravityFontCss,
  buildNativeMenuOverlayCss,
  buildInjectedCss,
  buildNonIconSelector,
  isIconLigatureToken,
  stripCssQuotes,
  cssStringContent,
  isIconFontFamily,
  probeAndProtectIconElement,
};
if (typeof module !== 'undefined' && module.exports) module.exports = api;

function install() {
  const { ipcRenderer } = require('electron');
  let prefs = {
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
  };
  let lastSent = '';
  let sidebarRoot = null;
  let mainRoot = null;
  let sidebarObserver = null;
  let mainObserver = null;
  let sidebarResizeObserver = null;
  let chromeObserver = null;
  let bootstrapTimer = null;
  let bootstrapAttempts = 0;
  let cachedChatSize = null;
  let cachedItemSize = null;
  let bypassNextIntercept = false;
  let lastAccountTriggerEl = null;
  let lastMoreTriggerEl = null;
  let lastConvMenuTarget = null;
  let archivedKeys = new Set();
  let archivedTitleHashMap = new Map();
  const activeTitleHashSet = new Set();
  const searchScopeObservers = new Map();
  let showArchived = false;
  let dirtyWhileHidden = false;
  let lastDark = false;
  let currentZoom = 1;
  let lastSeamCssX = 0;
  let customSidebarWidth = null; // 用户拖拽调节后的偏好宽度（null 表示使用 Gemini 默认宽度）
  let sidebarUserCollapsed = false; // 用户点击关闭边栏期间暂停强制宽度覆盖，避免干扰原生收起动画
  let collapseClickedAt = 0;
  let sidebarLayoutCaptured = false;
  let isDraggingDivider = false;
  let dragStartX = 0;
  let dragStartWidth = 0;
  let dragRaf = 0;
  let pendingDragWidth = null;
  const original = new WeakMap();
  const touched = new Set();
  const probedIconNodes = new WeakMap();
  let divider = null;
  const timers = {};
  const throttleErrorCounts = new Map();
  let rafThemePending = false;
  let pendingAddedNodes = new Set();
  let mutationRafId = 0;
  let cachedZoomScrollContainer = null;
  let lastZoomCheckedPath = '';
  let legacyTitleArchiveNotified = false;

  function throttle(key, fn, ms) {
    if (timers[key]) return;
    timers[key] = setTimeout(() => {
      timers[key] = null;
      try {
        fn();
      } catch (err) {
        const count = (throttleErrorCounts.get(key) || 0) + 1;
        throttleErrorCounts.set(key, count);
        if (count === 1 || count % 20 === 0) {
          console.warn(`[gemini-preload] ${key} 异常 (第 ${count} 次):`, err);
          try {
            ipcRenderer.send('gemini:preload-error', {
              key,
              message: err && err.message ? err.message : String(err),
              count,
            });
          } catch {
            // ignore IPC failure during teardown
          }
        }
      }
    }, ms);
  }

  function scheduleThemeSample() {
    if (rafThemePending) return;
    rafThemePending = true;
    requestAnimationFrame(() => {
      rafThemePending = false;
      try {
        sampleTheme();
      } catch {
        // ignore
      }
    });
  }

  function injectPreconnectHints() {
    if (!document.head) return;
    for (const origin of ['https://ogs.google.com', 'https://lh3.googleusercontent.com']) {
      if (document.head.querySelector(`link[rel="preconnect"][href="${origin}"]`)) continue;
      const link = document.createElement('link');
      link.rel = 'preconnect';
      link.href = origin;
      link.crossOrigin = 'anonymous';
      document.head.appendChild(link);
    }
  }

  function ensureInjectedStyle() {
    const root = document.documentElement;
    if (!root) return;
    root.dataset.giUnbold = prefs.sidebarSelectedBold ? '0' : '1';
    root.dataset.giAgFont = prefs.antigravityFont === false ? '0' : '1';
    root.dataset.giHidePromo = prefs.hideDownloadAppPromo === false ? '0' : '1';
    root.dataset.giShowArchived = showArchived ? '1' : '0';
    const isCustom = prefs.sidebarFont === 'custom';
    root.dataset.giSbCustom = isCustom ? '1' : '0';
    if (isCustom) {
      const sz = Math.max(10, Math.min(24, Number(prefs.sidebarFontSize) || 14));
      root.style.setProperty('--gi-sb-size', `${sz}px`);
    } else {
      root.style.removeProperty('--gi-sb-size');
    }
    const chatZoom = normalizeChatZoom(prefs.pageZoom);
    const hasChatZoom = Math.abs(chatZoom - 1) > 0.001;
    root.dataset.giChatZoom = hasChatZoom ? '1' : '0';
    if (hasChatZoom) {
      root.style.setProperty('--gi-chat-zoom', String(chatZoom));
    } else {
      root.style.removeProperty('--gi-chat-zoom');
    }
    let styleEl = document.getElementById(STYLE_ID);
    if (!styleEl) {
      styleEl = document.createElement('style');
      styleEl.id = STYLE_ID;
      styleEl.textContent = buildInjectedCss();
      (document.head || root).appendChild(styleEl);
    }
  }

  function isInsideChatContent(el) {
    return Boolean(el && el.closest && el.closest('message-content, model-response, user-query, .markdown, [role="article"]'));
  }

  function readIconText(iconEl) {
    if (!iconEl) return '';
    const txt = (iconEl.textContent || '').trim();
    if (txt) return txt;
    return (iconEl.getAttribute('fonticon') || iconEl.getAttribute('data-mat-icon-name') || iconEl.getAttribute('data-icon') || '').trim();
  }

  /**
   * 扫描指定子树中的 Material / Google Symbols 连字图标（含混淆类名与 ::before 伪元素图标），
   * 自动挂载 data-gi-icon="1" 免疫字体覆盖，彻底杜绝 "search" 等图标连字退化为截断英文文本。
   */
  function protectIconFonts(rootNode) {
    const scope = rootNode && rootNode.nodeType === 1 ? rootNode : document.body;
    if (!scope || !scope.isConnected) return;

    const tryProbe = (el) => {
      if (!el || el.nodeType !== 1) return;
      if (el.getAttribute('data-gi-icon') === '1' || el.getAttribute(HOME_BTN_ATTR) === '1') return;
      if (el.closest && el.closest('svg')) return;
      const cls = typeof el.className === 'string' ? el.className : '';
      const parentCls = el.parentElement && typeof el.parentElement.className === 'string' ? el.parentElement.className : '';
      const txt = (el.textContent || '').trim();
      const sig = `${cls}|${parentCls}|${txt}`;
      if (probedIconNodes.get(el) === sig) return;
      // 若当前计算字体已是图标字体（已由 CSS 规则妥善保护），无需改动 DOM，零回流缓存放行
      const curSt = getComputedStyle(el);
      const curBefore = getComputedStyle(el, '::before');
      const curAfter = getComputedStyle(el, '::after');
      if (isIconFontFamily(curSt && curSt.fontFamily)
        || isIconFontFamily(curBefore && curBefore.fontFamily)
        || isIconFontFamily(curAfter && curAfter.fontFamily)) {
        probedIconNodes.set(el, sig);
        return;
      }
      const matched = probeAndProtectIconElement(el, getComputedStyle, sidebarRoot);
      if (!matched) {
        probedIconNodes.set(el, sig);
      }
    };

    // 1. 扫描所有短小写连字文本节点（如 "search" / "close" / "more_vert"，兼容内含空 ripple 子节点的图标元素）
    const walker = document.createTreeWalker(scope, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const raw = n.nodeValue;
      if (!raw || raw.length > 44) continue;
      if (!isIconLigatureToken(raw)) continue;
      const el = n.parentElement;
      if (!el || !isIconLigatureToken(el.textContent)) continue;
      const tag = el.tagName;
      if (tag === 'SCRIPT' || tag === 'STYLE' || tag === 'NOSCRIPT' || tag === 'TEXTAREA') continue;
      tryProbe(el);
    }

    // 2. 扫描按钮/链接内通过 ::before / ::after 注入连字（如 content: "search"）的空图标节点
    if (!isInsideChatContent(scope)) {
      const btnSel = 'button, a, [role="button"]';
      const controls = [];
      if (scope.matches && scope.matches(btnSel)) controls.push(scope);
      if (scope.querySelectorAll) {
        for (const c of scope.querySelectorAll(btnSel)) controls.push(c);
      }
      for (const ctrl of controls) {
        if (ctrl.getAttribute(HOME_BTN_ATTR) === '1' || isInsideChatContent(ctrl)) continue;
        const r = ctrl.getBoundingClientRect();
        if (r.width === 0 || r.height === 0 || r.width > 64 || r.height > 64) continue;
        const targets = [ctrl, ...ctrl.querySelectorAll('span, div, i')];
        for (const el of targets) {
          if (el.getAttribute('data-gi-icon') === '1') continue;
          if (el.closest && el.closest('svg')) continue;
          const beforeContent = cssStringContent(getComputedStyle(el, '::before').content);
          const afterContent = cssStringContent(getComputedStyle(el, '::after').content);
          if (isIconLigatureToken(beforeContent) || isIconLigatureToken(afterContent)) {
            tryProbe(el);
          }
        }
      }
    }
  }

  /** 提取元素内排除图标后的原始连贯文本（不在 <mark>/<b> 搜索高亮切分处插入多余空格） */
  function extractRawCleanText(el) {
    if (!el) return '';
    let buf = '';
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const val = n.nodeValue;
      if (!val) continue;
      const p = n.parentElement;
      if (p && p.closest(ICON_ANY_QUERY_SEL)) continue;
      buf += val;
    }
    return buf.replace(/\s+/g, ' ').trim();
  }

  /** 提取按钮/链接内排除 Material 图标字体与 SVG 后的纯人类可读文本 */
  function extractCleanControlText(el) {
    if (!el) return '';
    const parts = [];
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const val = n.nodeValue && n.nodeValue.trim();
      if (!val) continue;
      const p = n.parentElement;
      if (p && p.closest(ICON_ANY_QUERY_SEL)) {
        continue;
      }
      parts.push(val);
    }
    return parts.join(' ').replace(/\s+/g, ' ').trim();
  }

  function inspectPromoElement(el) {
    if (!el || el.nodeType !== 1) return false;
    if (el.getAttribute('data-gi-download-promo') === '1' || el.getAttribute(HOME_BTN_ATTR) === '1') return false;
    if (isInsideChatContent(el)) return false;
    // 使用 textContent 替代 innerText，彻底消除每次扫描新节点时的同步强制布局回流
    const text = (el.textContent || '').trim();
    const ariaLabel = el.getAttribute('aria-label') || '';
    const title = el.getAttribute('title') || '';
    const href = el.getAttribute('href') || '';
    const testId = el.getAttribute('data-test-id') || el.getAttribute('data-testid') || '';
    if (text.length > 64 && !href && !testId) return false;
    const cleanText = extractCleanControlText(el);
    if (!isDownloadAppPromo({ text, cleanText, ariaLabel, title, href, testId })) return false;

    el.setAttribute('data-gi-download-promo', '1');
    // 若外层存在单子元素推广包装节点（如 <download-app-button> / <div class="...download...">），一并隐藏消除残留空白
    const parent = el.parentElement;
    if (parent && parent !== document.body && parent.children.length === 1) {
      const pTag = parent.tagName.toLowerCase();
      const pCls = typeof parent.className === 'string' ? parent.className : '';
      if (/download|promo|install|get-app/i.test(`${pTag} ${pCls}`)) {
        parent.setAttribute('data-gi-download-promo', '1');
      }
    }
    return true;
  }

  function scanPromoSubtree(rootNode) {
    if (!rootNode || rootNode.nodeType !== 1) return;
    if (isInsideChatContent(rootNode)) return;
    const sel = 'button, a, [role="button"], [role="link"], mat-chip, download-app-button, desktop-app-promo, [class*="download-app" i], [data-test-id*="download" i]';
    if (rootNode.matches && rootNode.matches(sel)) {
      inspectPromoElement(rootNode);
    }
    const candidates = rootNode.querySelectorAll ? rootNode.querySelectorAll(sel) : [];
    for (const el of candidates) {
      inspectPromoElement(el);
    }
  }

  function markDownloadAppPromos() {
    if (!document.body) return;
    scanPromoSubtree(document.body);
  }

  /**
   * v2.4.0：首页、搜索、展开/收起侧边栏已统一迁入 App 顶部栏（Antigravity 风格）。
   * 清理页面内旧版浮动首页按钮，并将网页侧边栏顶部重复的「搜索 / 展开或收起边栏」按钮标记隐藏（保留节点供顶栏触发）。
   */
  function hideHomeButton() {
    const existing = document.querySelector(`[${HOME_BTN_ATTR}="1"]`);
    if (existing && existing.parentElement) existing.parentElement.removeChild(existing);
  }

  function isInsideModalOrChat(el) {
    if (!el || el.nodeType !== 1) return true;
    if (isInsideChatContent(el)) return true;
    return Boolean(el.closest && el.closest(
      '.cdk-overlay-pane, [role="dialog"], mat-dialog-container, search-dialog, search-results, [class*="search-dialog" i], [class*="search-results" i], input-container, bard-input-container, rich-textarea',
    ));
  }

  function isForbiddenToggleButton(el) {
    if (!el || el.nodeType !== 1) return true;
    if (el.tagName !== 'BUTTON' && el.getAttribute('role') !== 'button') return true;
    if (el.tagName === 'A') return true;
    if (el.disabled || el.getAttribute('aria-disabled') === 'true') return true;
    if (el.closest && el.closest(FORBIDDEN_TOGGLE_ANCESTOR_SEL)) return true;
    if (el.parentElement && el.parentElement.closest && el.parentElement.closest('a[href]')) return true;
    return false;
  }

  function isElementDisplayed(el) {
    if (!el || !el.isConnected) return false;
    let cur = el;
    for (let depth = 0; depth < 6 && cur && cur !== document.body; depth += 1) {
      if (cur.hasAttribute && (cur.hasAttribute('hidden') || cur.hasAttribute('inert'))) return false;
      const st = getComputedStyle(cur);
      if (st.display === 'none' || st.visibility === 'hidden') return false;
      cur = cur.parentElement;
    }
    return true;
  }

  function readButtonTriggerInfo(btn) {
    if (!btn) return {};
    let iconText = '';
    if (btn.querySelectorAll) {
      for (const ic of btn.querySelectorAll(ICON_FONT_QUERY_SEL)) {
        const t = readIconText(ic)
          || (ic.getAttribute && (ic.getAttribute('svgicon') || ic.getAttribute('data-mat-icon-name')))
          || '';
        if (t) {
          iconText = String(t).trim();
          break;
        }
      }
      if (!iconText) {
        const svg = btn.querySelector('svg[data-icon], svg[aria-label]');
        if (svg) iconText = (svg.getAttribute('data-icon') || svg.getAttribute('aria-label') || '').trim();
      }
    }
    let ariaLabel = (btn.getAttribute && btn.getAttribute('aria-label')) || '';
    if (!ariaLabel && btn.querySelector) {
      const labelled = btn.querySelector('[aria-label]');
      if (labelled) ariaLabel = labelled.getAttribute('aria-label') || '';
    }
    const parentEl = btn.parentElement;
    const parentIsCustomEl = Boolean(parentEl && parentEl.tagName && parentEl.tagName.includes('-'));
    const title = (btn.getAttribute && (btn.getAttribute('title') || btn.getAttribute('mattooltip') || btn.getAttribute('data-tooltip')))
      || (parentIsCustomEl && parentEl.getAttribute && (parentEl.getAttribute('mattooltip') || parentEl.getAttribute('title')))
      || '';
    const ownDataTestId = (btn.getAttribute && (btn.getAttribute('data-test-id') || btn.getAttribute('data-testid')))
      || (parentIsCustomEl && parentEl.getAttribute && (parentEl.getAttribute('data-test-id') || parentEl.getAttribute('data-testid')))
      || '';
    const ancHost = !ownDataTestId && btn.closest ? btn.closest('[data-test-id], [data-testid]') : null;
    const ancTid = ancHost ? (ancHost.getAttribute('data-test-id') || ancHost.getAttribute('data-testid') || '') : '';
    const dataTestId = ownDataTestId || (SIDEBAR_TOGGLE_TESTID_RE.test(ancTid) ? ancTid : '');

    const ownHref = (btn.getAttribute && btn.getAttribute('href')) || '';
    const ancLink = btn.parentElement && btn.parentElement.closest ? btn.parentElement.closest('a[href]') : null;
    const ancHref = ancLink ? (ancLink.getAttribute('href') || '') : '';
    const disabled = Boolean(btn.disabled || (btn.getAttribute && btn.getAttribute('aria-disabled') === 'true'));
    const ariaControls = (btn.getAttribute && btn.getAttribute('aria-controls')) || '';
    const ariaHaspopup = (btn.getAttribute && btn.getAttribute('aria-haspopup')) || '';
    const inExpandableSection = Boolean(btn.closest && btn.closest(FORBIDDEN_TOGGLE_ANCESTOR_SEL));
    return {
      tagName: btn.tagName || '',
      href: ownHref || ancHref,
      insideLinkWithHref: Boolean(ancLink && hasRealNavigationHref(ancHref)),
      disabled,
      ariaLabel,
      title,
      text: ((btn.innerText || btn.textContent) || '').trim(),
      iconText,
      dataTestId,
      ownDataTestId,
      ariaControls,
      ariaHaspopup,
      inExpandableSection,
      className: typeof btn.className === 'string' ? btn.className : '',
    };
  }

  /**
   * 基于 Gemini 真实 DOM 状态精准判断侧边栏当前是「展开」还是「折叠」：
   *  - 展开态：存在 .sidenav-header-buttons .close-sidenav-button button，bard-sidenav 含 .sidenav-open，chat-app 含 .side-nav-open；
   *  - 折叠态：.sidenav-header-buttons 被卸载，side-nav-sparkle-button button 解除 disabled 且 display:flex，bard-sidenav 含 .collapsed。
   */
  function isGeminiSidenavExpanded() {
    const closeBtn = document.querySelector(CLOSE_SIDENAV_BTN_SEL);
    if (closeBtn && closeBtn.isConnected && !isForbiddenToggleButton(closeBtn)) return true;

    const openBtn = document.querySelector(OPEN_SIDENAV_BTN_SEL);
    if (openBtn && openBtn.isConnected && !isForbiddenToggleButton(openBtn) && isElementDisplayed(openBtn)) {
      return false;
    }

    const sidenav = document.querySelector('bard-sidenav');
    if (sidenav) {
      if (sidenav.classList.contains('sidenav-open')) return true;
      if (sidenav.classList.contains('collapsed')) return false;
    }
    const chatApp = document.querySelector('chat-app');
    if (chatApp && chatApp.classList.contains('side-nav-open')) return true;

    const curW = sidebarRoot && sidebarRoot.isConnected ? sidebarRoot.getBoundingClientRect().width : 0;
    return curW >= 150 && !isSidebarCollapsed(sidebarRoot);
  }

  /** 精准定位「关闭/收起侧边栏」按钮（仅在展开态存在：.sidenav-header-buttons .close-sidenav-button button / fonticon="side_nav"） */
  function findCloseSidebarButton() {
    // 1. 官方精确组件选择器（最高优先级，0 歧义）
    for (const btn of document.querySelectorAll(CLOSE_SIDENAV_BTN_SEL)) {
      if (!isForbiddenToggleButton(btn)) return btn;
    }
    // 2. 官方精确图标 fonticon="side_nav"
    for (const ic of document.querySelectorAll('mat-icon[fonticon="side_nav"], mat-icon[data-mat-icon-name="side_nav"], mat-icon[fonticon="left_panel_close"], mat-icon[fonticon="dock_to_right"]')) {
      const btn = ic.closest && ic.closest('button');
      if (btn && !isForbiddenToggleButton(btn)) return btn;
    }
    // 3. 受限作用域兜底（严格仅限 .sidenav-header-buttons 或 [data-test-id="side-nav-menu-button"]，绝不扫描 expandable-section 或会话区）
    for (const btn of document.querySelectorAll('.sidenav-header-buttons button, [data-test-id="side-nav-menu-button"] button, [data-test-id="side-nav-menu-button"]')) {
      if (isForbiddenToggleButton(btn)) continue;
      const info = readButtonTriggerInfo(btn);
      if (isSidebarToggleTrigger(info)) return btn;
    }
    return null;
  }

  /** 精准定位「打开/展开侧边栏」按钮（折叠态下由 side-nav-sparkle-button button / fonticon="side_nav_expand" 承载） */
  function findOpenSidebarButton() {
    // 1. 官方精确组件选择器（最高优先级，仅取未 disabled 且可见的 <button>，绝不碰 <a href="/"> Logo）
    for (const btn of document.querySelectorAll(OPEN_SIDENAV_BTN_SEL)) {
      if (!isForbiddenToggleButton(btn) && isElementDisplayed(btn)) return btn;
    }
    // 2. 官方精确图标 fonticon="side_nav_expand"
    for (const ic of document.querySelectorAll('mat-icon[fonticon="side_nav_expand"], mat-icon[data-mat-icon-name="side_nav_expand"], mat-icon[fonticon="left_panel_open"], mat-icon[fonticon="dock_to_left"]')) {
      const btn = ic.closest && ic.closest('button');
      if (btn && !isForbiddenToggleButton(btn) && isElementDisplayed(btn)) return btn;
    }
    // 3. 兼容旧版单按钮布局兜底（仅限 chat-app-side-nav-menu-button 或 [data-test-id="side-nav-menu-button"]）
    for (const btn of document.querySelectorAll('chat-app-side-nav-menu-button button, [data-test-id="side-nav-menu-button"] button, [data-test-id="side-nav-menu-button"]')) {
      if (isForbiddenToggleButton(btn) || !isElementDisplayed(btn)) continue;
      const info = readButtonTriggerInfo(btn);
      if (isSidebarToggleTrigger(info)) return btn;
    }
    return null;
  }

  function syncMovedSidebarTopButtons() {
    hideHomeButton();
    if (!document.body) return;
    if (!sidebarRoot || !sidebarRoot.isConnected) {
      const found = findSidebar();
      if (found) attachSidebar(found);
    }
    // 清除任何可能残留的非头部错误标记（只允许展开态 .sidenav-header-buttons 内的搜索/关闭边栏按钮隐藏，绝不隐藏 side-nav-sparkle-button 与任何分组按钮）
    for (const el of document.querySelectorAll(`[${MOVED_BTN_ATTR}]`)) {
      const inHeaderButtons = Boolean(el.closest && el.closest('.sidenav-header-buttons'));
      if (!inHeaderButtons) {
        el.removeAttribute(MOVED_BTN_ATTR);
        el.removeAttribute('data-gi-moved-by');
        el.removeAttribute('data-gi-orig-top');
        el.removeAttribute('data-gi-orig-left');
      }
    }
    for (const btn of document.querySelectorAll(CLOSE_SIDENAV_BTN_SEL)) {
      if (!isForbiddenToggleButton(btn)) btn.setAttribute(MOVED_BTN_ATTR, 'sidebar-toggle');
    }
    for (const btn of document.querySelectorAll(EXPANDED_SEARCH_BTN_SEL)) {
      if (!btn.disabled && btn.getAttribute('aria-disabled') !== 'true') btn.setAttribute(MOVED_BTN_ATTR, 'search');
    }
  }

  function ensureSidebarHomeButton() {
    syncMovedSidebarTopButtons();
  }

  function triggerWebSidebarToggle() {
    if (!sidebarRoot || !sidebarRoot.isConnected) {
      const found = findSidebar();
      if (found) attachSidebar(found);
    }
    const expanded = isGeminiSidenavExpanded();
    const targetBtn = expanded ? findCloseSidebarButton() : findOpenSidebarButton();
    if (!targetBtn || !targetBtn.isConnected) {
      console.warn('[gemini-preload] sidebar-toggle: 未找到对应状态按钮', { expanded });
      return false;
    }

    if (expanded) {
      sidebarUserCollapsed = true;
      collapseClickedAt = Date.now();
      clearSidebarWidthOverride();
    } else {
      sidebarUserCollapsed = false;
      collapseClickedAt = 0;
    }

    targetBtn.click();

    const syncAfterToggle = () => {
      if (!sidebarUserCollapsed) syncSavedSidebarWidth();
      syncMovedSidebarTopButtons();
      scheduleThemeSample();
    };
    requestAnimationFrame(syncAfterToggle);
    setTimeout(syncAfterToggle, 120);
    setTimeout(syncAfterToggle, 340);
    setTimeout(syncAfterToggle, 520);
    return true;
  }

  function findSearchButton() {
    // 1. 展开态侧栏顶部搜索按钮
    for (const btn of document.querySelectorAll(EXPANDED_SEARCH_BTN_SEL)) {
      if (btn && btn.isConnected && !btn.disabled && btn.getAttribute('aria-disabled') !== 'true') return btn;
    }
    // 2. 折叠态迷你侧栏中的 <a href="/search"> 搜索入口
    for (const link of document.querySelectorAll('bard-sidenav a[href="/search"], bard-sidenav a[href$="/search"]')) {
      if (link && link.isConnected) return link;
    }
    // 3. 兼容旧版兜底
    for (const el of document.querySelectorAll('bard-sidenav button, bard-sidenav a[href*="/search"]')) {
      if (isInsideModalOrChat(el)) continue;
      const info = readButtonTriggerInfo(el);
      if (isSearchTrigger(info)) return el;
    }
    return null;
  }

  function triggerWebSearch() {
    // 若搜索弹窗或搜索页输入框已打开，直接聚焦输入框并同步归档屏蔽
    const openScopes = collectActiveSearchScopes();
    for (const scope of openScopes) {
      const inp = scope.querySelector && [...scope.querySelectorAll('input, textarea, [role="searchbox"], [contenteditable="true"]')].find((el) => {
        if (!isSearchInputElement(el)) return false;
        const r = el.getBoundingClientRect();
        return r.width > 40 && r.height > 12;
      });
      if (inp) {
        inp.focus();
        applyArchivedToSearchScopes();
        return true;
      }
    }

    const btn = findSearchButton();
    if (btn) {
      btn.click();
      const guardAfterSearch = () => {
        syncMovedSidebarTopButtons();
        applyArchivedToSearchScopes();
        for (const pane of document.querySelectorAll('.cdk-overlay-pane, [role="dialog"], mat-dialog-container, search-dialog, search-results')) {
          protectIconFonts(pane);
          const inp = [...pane.querySelectorAll('input, textarea, [role="searchbox"]')].find((el) => isSearchInputElement(el));
          if (inp && document.activeElement !== inp) {
            try { inp.focus(); } catch { /* ignore */ }
          }
        }
      };
      requestAnimationFrame(guardAfterSearch);
      setTimeout(guardAfterSearch, 80);
      setTimeout(guardAfterSearch, 240);
      setTimeout(guardAfterSearch, 520);
      return true;
    }

    ipcRenderer.send('gemini:open-search-fallback');
    return true;
  }

  function findConversationRowElement(node) {
    if (!node || !sidebarRoot || !sidebarRoot.contains(node)) return null;
    let cur = node;
    let best = null;
    while (cur && cur !== sidebarRoot && cur !== document.body) {
      const r = cur.getBoundingClientRect();
      if (r.height >= 26 && r.height <= 80 && r.width >= 120) {
        const links = cur.querySelectorAll('a[href*="/app/"], a[href*="/gem/"]');
        if (links.length <= 1) {
          best = cur;
        } else {
          break;
        }
      } else if (best && r.height > 84) {
        break;
      }
      cur = cur.parentElement;
    }
    return best;
  }

  function extractRowIdentifiers(row) {
    if (!row || row.nodeType !== 1) return { primary: null, keys: [], title: '' };
    const link = row.matches && row.matches('a[href]')
      ? row
      : row.querySelector('a[href*="/app/"], a[href*="/gem/"], a[href]');
    const href = link ? (link.getAttribute('href') || '') : '';
    const jslog = row.getAttribute('jslog') || (link && link.getAttribute('jslog')) || '';
    const dataId = row.getAttribute('data-conversation-id')
      || row.getAttribute('data-id')
      || (link && (link.getAttribute('data-conversation-id') || link.getAttribute('data-id')))
      || '';
    const titleNode = row.querySelector('.conversation-title, [class*="conversation-title"], [class*="title"]') || link || row;
    const title = extractCleanControlText(titleNode);
    // 严格仅使用稳定对话 ID（id:...），彻底杜绝同名对话按 title: 误归档或连带取消归档
    const idKey = extractConversationIdentity({ href, jslog, dataId });
    return { primary: idKey, keys: idKey ? [idKey] : [], title };
  }

  function isRowArchived(keys) {
    return keys.some((k) => k && k.startsWith('id:') && archivedKeys.has(k));
  }

  function countMatchedArchivedRows() {
    if (!sidebarRoot || !sidebarRoot.isConnected) return 0;
    return sidebarRoot.querySelectorAll('[data-gi-archived="1"]').length;
  }

  function notifyLegacyTitleKeysOnce() {
    if (legacyTitleArchiveNotified) return;
    const legacyCount = [...archivedKeys].filter((k) => k.startsWith('title:')).length;
    if (legacyCount > 0) {
      legacyTitleArchiveNotified = true;
      // N6：自动移除已废弃的旧版 title: 键并立即回写配置，杜绝每次启动或刷新反复弹提示
      const cleanIds = [...archivedKeys].filter((k) => k.startsWith('id:'));
      archivedKeys = new Set(cleanIds);
      ipcRenderer.send('gemini:save-archived-conversations', {
        ids: cleanIds,
        titleHashes: serializeArchivedTitleHashes(),
      });
      ipcRenderer.send('gemini:toast', {
        message: `已自动清理 ${legacyCount} 条旧版按标题保存的归档记录（新版仅按唯一 ID 匹配以防误隐藏同名对话）`,
        level: 'info',
      });
    }
  }

  function findArchivedTitleElement(row) {
    if (!row || row.nodeType !== 1) return null;
    const direct = row.querySelector('.conversation-title, [class*="conversation-title"], [class*="title"]');
    if (direct && direct !== row) return direct;
    const walker = document.createTreeWalker(row, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      if (!n.nodeValue || !n.nodeValue.trim()) continue;
      const p = n.parentElement;
      if (!p || p === row) continue;
      if (p.closest(`${ICON_ANY_QUERY_SEL}, button`)) continue;
      if (p.tagName === 'A') continue;
      return p;
    }
    return null;
  }

  function syncArchivedTitleFade(row, archived) {
    if (!row || row.nodeType !== 1) return;
    if (!archived) {
      row.removeAttribute('data-gi-archived-pad');
      row.style.removeProperty('--gi-arch-fade-start');
      row.style.removeProperty('--gi-arch-fade-end');
      for (const old of row.querySelectorAll('[data-gi-archived-title="1"]')) {
        old.removeAttribute('data-gi-archived-title');
      }
      return;
    }
    const titleEl = findArchivedTitleElement(row);
    if (!titleEl) {
      row.setAttribute('data-gi-archived-pad', '1');
      return;
    }
    row.removeAttribute('data-gi-archived-pad');
    if (titleEl.getAttribute('data-gi-archived-title') !== '1') {
      for (const old of row.querySelectorAll('[data-gi-archived-title="1"]')) {
        if (old !== titleEl) old.removeAttribute('data-gi-archived-title');
      }
      titleEl.setAttribute('data-gi-archived-title', '1');
    }
    if (!showArchived) return;
    const rowRect = row.getBoundingClientRect();
    const titleRect = titleEl.getBoundingClientRect();
    if (rowRect.width > 80 && titleRect.width >= rowRect.width * 0.5) {
      const { fadeStart, fadeEnd } = computeArchivedTitleFadeMetrics({
        rowRight: rowRect.right,
        titleRight: titleRect.right,
      });
      row.style.setProperty('--gi-arch-fade-start', `${fadeStart}px`);
      row.style.setProperty('--gi-arch-fade-end', `${fadeEnd}px`);
    }
  }

  const ROW_CANDIDATE_SEL = 'a[href*="/app/"], a[href*="/gem/"], [data-test-id="conversation"], [class*="conversation-item"], [role="listitem"]';

  function collectConversationRowsInScope(scopeNode, outRows) {
    if (!scopeNode || scopeNode.nodeType !== 1) return;
    const nodes = [];
    if (scopeNode.matches && scopeNode.matches(ROW_CANDIDATE_SEL)) nodes.push(scopeNode);
    if (scopeNode.querySelectorAll) {
      for (const n of scopeNode.querySelectorAll(ROW_CANDIDATE_SEL)) nodes.push(n);
    }
    for (const node of nodes) {
      if (node.tagName === 'A') {
        const href = node.getAttribute('href') || '';
        if (!/\/(?:app|gem\/[^/]+)\/[a-z0-9_-]{8,}/i.test(href)) continue;
      }
      const row = findConversationRowElement(node) || node;
      const r = row.getBoundingClientRect();
      if (r.top < 110 || r.height > 80) continue;
      outRows.add(row);
    }
  }

  function serializeArchivedTitleHashes() {
    const out = {};
    for (const [k, v] of archivedTitleHashMap.entries()) {
      if (k && k.startsWith('id:') && archivedKeys.has(k) && v) {
        out[k] = v;
      }
    }
    return out;
  }

  function applyArchivedToRowSet(rows) {
    let newlyLearnedHashes = false;
    for (const row of rows) {
      const { primary, keys, title } = extractRowIdentifiers(row);
      const archived = isRowArchived(keys);
      const next = archived ? '1' : '0';
      if (row.getAttribute('data-gi-archived') !== next) {
        row.setAttribute('data-gi-archived', next);
      }
      if (title) {
        const digest = hashArchiveTitle(title);
        if (digest) {
          if (archived) {
            const idKey = (primary && primary.startsWith('id:')) ? primary : keys.find((k) => k && k.startsWith('id:'));
            if (idKey && archivedTitleHashMap.get(idKey) !== digest) {
              archivedTitleHashMap.set(idKey, digest);
              newlyLearnedHashes = true;
            }
          } else {
            activeTitleHashSet.add(digest);
          }
        }
      }
      syncArchivedTitleFade(row, archived);
    }
    if (newlyLearnedHashes) {
      throttle('save-arch-titles', () => {
        const payload = serializeArchivedTitleHashes();
        if (Object.keys(payload).length) {
          ipcRenderer.send('gemini:save-archived-titles', payload);
        }
      }, 450);
    }
  }

  const SEARCH_RESULT_CANDIDATE_SEL = [
    'a[href*="/app/"]',
    'a[href*="/gem/"]',
    '[role="option"]',
    '[role="listitem"]',
    '[role="button"]',
    '[tabindex="0"]',
    'button',
    'li',
    'mat-list-item',
    'search-result',
    '[class*="search-result" i]',
    '[class*="result-item" i]',
    '[class*="result-row" i]',
    '[class*="conversation" i]',
    '[data-test-id*="search-result" i]',
    '[data-test-id*="conversation" i]',
    '[jslog]',
  ].join(', ');

  const SINGLE_SEARCH_ITEM_WRAPPER_SEL = 'li, [role="listitem"], [role="option"], mat-list-item, search-result, [class*="result-item" i], [class*="result-row" i], [class*="result-card" i], [class*="search-result" i], [class*="conversation-item" i]';
  const MULTI_RESULT_CONTAINER_RE = /(?:^|[\s_-])(?:results|result-list|results-list|list|listbox|container|dialog|modal|overlay|content|body|panel|scroll|scroller)(?:$|[\s_-])/i;

  function isMultiResultContainer(el) {
    if (!el || el.nodeType !== 1) return true;
    const tag = el.tagName;
    if (tag === 'UL' || tag === 'OL' || tag === 'BODY' || tag === 'HTML' || tag === 'MAIN' || tag === 'NAV' || tag === 'ASIDE') return true;
    const role = (el.getAttribute('role') || '').toLowerCase();
    if (role === 'list' || role === 'listbox' || role === 'dialog' || role === 'menu' || role === 'main') return true;
    if (el.classList && (el.classList.contains('cdk-overlay-pane') || el.classList.contains('mat-mdc-dialog-surface'))) return true;
    const cls = typeof el.className === 'string' ? el.className : '';
    if (cls && MULTI_RESULT_CONTAINER_RE.test(cls)) return true;
    return false;
  }

  /** 严格判定输入框是否为对话搜索框（N5：绝不把重命名弹窗或 Gems 表单的普通输入框误判为搜索框） */
  function isSearchInputElement(inp) {
    if (!inp || inp.nodeType !== 1) return false;
    if (inp.closest && inp.closest('input-container, bard-input-container, input-area-v2, rich-textarea')) return false;
    const type = (inp.getAttribute('type') || '').toLowerCase();
    const role = (inp.getAttribute('role') || '').toLowerCase();
    if (type === 'search' || role === 'searchbox') return true;
    const hint = `${inp.getAttribute('placeholder') || ''} ${inp.getAttribute('aria-label') || ''} ${inp.getAttribute('name') || ''} ${inp.getAttribute('data-test-id') || ''}`;
    return SEARCH_LABEL_RE.test(hint);
  }

  function isSearchContainerElement(el) {
    if (!el || el.nodeType !== 1 || !el.isConnected) return false;
    if (isInsideChatContent(el)) return false;
    if (sidebarRoot && (el === sidebarRoot || el.contains(sidebarRoot))) return false;
    if (el.matches('.mat-mdc-menu-panel, [role="menu"]') || el.querySelector('.mat-mdc-menu-panel, [role="menu"]')) {
      return false;
    }
    if (el.matches('search-dialog, search-page, search-results, bard-search, [class*="search-dialog" i], [class*="search-modal" i], [class*="search-panel" i], [class*="search-results" i], [class*="search-overlay" i], [data-test-id*="search" i]')) {
      return true;
    }
    const label = `${el.getAttribute('aria-label') || ''} ${typeof el.className === 'string' ? el.className : ''}`;
    if (/search|搜索|搜尋/i.test(label)) return true;
    // 仅当弹窗/列表内包含明确的搜索框（[type="search"] / [role="searchbox"] / 含「搜索」占位提示）时才视为搜索容器
    const inputs = el.querySelectorAll ? el.querySelectorAll('input:not([type="hidden"]):not([type="checkbox"]):not([type="radio"]), [role="searchbox"]') : [];
    for (const inp of inputs) {
      if (isSearchInputElement(inp)) return true;
    }
    return false;
  }

  function collectActiveSearchScopes() {
    const scopes = new Set();
    const candidates = document.querySelectorAll(
      '.cdk-overlay-pane, [role="dialog"], mat-dialog-container, search-dialog, search-page, search-results, bard-search, [class*="search-dialog" i], [class*="search-modal" i], [class*="search-panel" i], [class*="search-results" i], [class*="search-overlay" i], [data-test-id*="search-dialog" i], [data-test-id*="search-results" i]',
    );
    for (const el of candidates) {
      if (isSearchContainerElement(el)) scopes.add(el);
    }

    // N5：仅从明确带搜索语义的输入框（绝不泛扫重命名/Gems 等普通输入框）向上定位自定义搜索面板
    const inputs = document.querySelectorAll('input[type="search"], [role="searchbox"], input[placeholder*="搜索"], input[placeholder*="搜尋"], input[placeholder*="Search" i], input[aria-label*="搜索"], input[aria-label*="Search" i]');
    for (const inp of inputs) {
      if (isInsideChatContent(inp) || !isSearchInputElement(inp)) continue;
      const r = inp.getBoundingClientRect();
      if (r.width < 40 || r.height < 14) continue;
      let cur = inp.parentElement;
      let panel = null;
      for (let d = 0; d < 6 && cur && cur !== document.body && cur !== document.documentElement; d += 1) {
        if (sidebarRoot && (cur === sidebarRoot || cur.contains(sidebarRoot))) break;
        const cr = cur.getBoundingClientRect();
        if (cr.height >= 120 && cr.width >= 200) {
          panel = cur;
          if (cur.matches('.cdk-overlay-pane, [role="dialog"], mat-dialog-container, search-dialog, search-page, main, [role="main"]')) break;
        }
        cur = cur.parentElement;
      }
      if (panel && !isInsideChatContent(panel)) scopes.add(panel);
    }

    if (window.location && isSearchRoute(window.location.pathname)) {
      const pane = (mainRoot && mainRoot.isConnected)
        ? mainRoot
        : document.querySelector('main, [role="main"], chat-window, mat-sidenav-content');
      if (pane && (!sidebarRoot || !pane.contains(sidebarRoot))) {
        scopes.add(pane);
      }
    }

    // 去重：若某容器已被外层搜索容器包含则只保留最外层，避免重复扫描
    const list = [...scopes];
    return list.filter((s) => !list.some((other) => other !== s && other.contains(s)));
  }

  function findSearchResultRowElement(node, scopeRoot) {
    if (!node || node.nodeType !== 1 || !scopeRoot) return null;
    if (node === scopeRoot || isInsideChatContent(node)) return null;
    if (sidebarRoot && sidebarRoot.contains(node)) return null;
    if (node.querySelector && node.querySelector('input, textarea, [role="searchbox"]')) return null;

    let best = node;
    let cur = node.parentElement;
    for (let depth = 0; depth < 4 && cur && cur !== scopeRoot && cur !== document.body; depth += 1) {
      if (isMultiResultContainer(cur)) break;
      if (sidebarRoot && (cur === sidebarRoot || cur.contains(sidebarRoot))) break;
      if (cur.querySelector('input, textarea, [role="searchbox"]')) break;
      const r = cur.getBoundingClientRect();
      if (r.height <= 0 || r.height > 260) break;
      const convLinks = cur.querySelectorAll('a[href*="/app/"], a[href*="/gem/"]');
      if (convLinks.length > 1) break;
      const interactiveItems = [...cur.querySelectorAll('[role="option"], [role="listitem"], search-result')]
        .filter((item) => item !== cur && item.getBoundingClientRect().width > 80);
      if (interactiveItems.length > 1) break;
      if (cur.matches(SINGLE_SEARCH_ITEM_WRAPPER_SEL)) {
        best = cur;
      } else {
        break;
      }
      cur = cur.parentElement;
    }
    return best;
  }

  function extractSearchRowDetails(row) {
    const attrStrings = [];
    const collectAttrs = (el) => {
      if (!el || !el.getAttribute) return;
      for (const attr of ['href', 'jslog', 'data-conversation-id', 'data-id', 'data-conv-id', 'data-item-id', 'id']) {
        const v = el.getAttribute(attr);
        if (v) attrStrings.push(v);
      }
    };
    collectAttrs(row);
    if (row.querySelectorAll) {
      for (const child of row.querySelectorAll('a[href], [jslog], [data-conversation-id], [data-id], [data-conv-id], [data-item-id]')) {
        collectAttrs(child);
      }
    }
    const idCheck = matchArchivedIdInStrings(attrStrings, archivedKeys);
    if (idCheck.hasExplicitId) {
      return { ...idCheck, candidateTitles: [] };
    }

    // N1：仅提取搜索结果行的「主标题元素」本身，绝不把摘要高亮片段（<span>/<mark>）或整行混入候选标题，避免误隐藏无关对话
    const SNIPPET_OR_DATE_RE = /snippet|excerpt|preview|summary|desc|body|date|time|timestamp|match|highlight/i;
    const explicitTitle = row.querySelector
      ? row.querySelector('.conversation-title, [class*="conversation-title" i], [class*="result-title" i], [class*="search-title" i], [class*="title" i], h1, h2, h3, h4')
      : null;
    if (explicitTitle && !explicitTitle.closest(ICON_ANY_QUERY_SEL)) {
      const txt = extractRawCleanText(explicitTitle);
      if (txt && txt.length >= 2 && txt.length <= 200) {
        return { ...idCheck, candidateTitles: [txt] };
      }
    }

    // 若无语义标题类名，仅取行内首个非图标、非摘要/日期的主标题容器（绝不扫描内联高亮 <span>/<mark>/<strong>）
    if (row.querySelectorAll) {
      const rowRect = row.getBoundingClientRect();
      for (const child of row.querySelectorAll('div, p, a, span')) {
        if (child.closest(ICON_ANY_QUERY_SEL)) continue;
        const cls = typeof child.className === 'string' ? child.className : '';
        if (SNIPPET_OR_DATE_RE.test(cls)) continue;
        // 跳过位于段落/摘要块内部的内联高亮 span
        if (child.tagName === 'SPAN' && child.parentElement && child.parentElement !== row) {
          const pTxt = extractRawCleanText(child.parentElement);
          const cTxt = extractRawCleanText(child);
          if (pTxt && cTxt && pTxt.length > cTxt.length + 1) continue;
        }
        const cr = child.getBoundingClientRect();
        if (rowRect.width > 120 && cr.left >= rowRect.left + rowRect.width * 0.55) continue; // 跳过右侧日期列
        const txt = extractRawCleanText(child);
        if (txt && txt.length >= 2 && txt.length <= 200) {
          return { ...idCheck, candidateTitles: [txt] };
        }
      }
    }
    return { ...idCheck, candidateTitles: [] };
  }

  /** 实测搜索结果行右侧日期文本（如「今天 / 昨天 / 2天 / 2026年12月10日」）的精确视觉边界 */
  function measureSearchRowDateRect(row, rowRect) {
    if (!row || !rowRect || rowRect.width < 120) return null;
    let bestRect = null;
    let bestEl = null;
    const walker = document.createTreeWalker(row, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const val = n.nodeValue && n.nodeValue.trim();
      if (!val || val.length > 28) continue;
      const p = n.parentElement;
      if (p && p.closest(ICON_ANY_QUERY_SEL)) continue;
      const range = document.createRange();
      range.selectNodeContents(n);
      const tr = range.getBoundingClientRect();
      if (tr.width <= 0 || tr.height <= 0 || tr.width > 160) continue;
      if (tr.left < rowRect.left + rowRect.width * 0.55) continue;
      if (rowRect.right - tr.right > 48) continue;
      if (!bestRect || tr.right > bestRect.right) {
        bestRect = { left: tr.left, right: tr.right, top: tr.top, bottom: tr.bottom, width: tr.width, height: tr.height };
        bestEl = p;
      }
    }
    return bestRect ? { rect: bestRect, el: bestEl } : null;
  }

  function clearSearchArchivedBadgeLayout(row) {
    if (!row || row.nodeType !== 1) return;
    row.style.removeProperty('--gi-search-badge-right');
    row.style.removeProperty('--gi-search-badge-top');
    row.style.removeProperty('--gi-sarch-fade-start');
    row.style.removeProperty('--gi-sarch-fade-end');
    for (const old of row.querySelectorAll('[data-gi-search-archived-title="1"]')) {
      old.removeAttribute('data-gi-search-archived-title');
    }
  }

  function syncSearchArchivedBadgeLayout(row) {
    if (!row || row.nodeType !== 1 || !row.isConnected) return;
    if (!showArchived || row.getAttribute(SEARCH_ARCHIVED_ATTR) !== '1') {
      clearSearchArchivedBadgeLayout(row);
      return;
    }
    const rowRect = row.getBoundingClientRect();
    if (rowRect.width < 80 || rowRect.height < 16) return;

    const dateHit = measureSearchRowDateRect(row, rowRect);
    const { rightPx, topPx } = computeSearchArchiveBadgeMetrics({
      rowRect,
      dateRect: dateHit ? dateHit.rect : null,
    });
    row.style.setProperty('--gi-search-badge-right', `${rightPx}px`);
    if (topPx !== null) {
      row.style.setProperty('--gi-search-badge-top', `${topPx}px`);
    } else {
      row.style.removeProperty('--gi-search-badge-top');
    }

    // 若左侧标题宽度延伸至「已归档」角标附近，仅在会碰撞时启用右侧平滑渐隐，常规短标题不加任何遮罩
    let titleEl = row.querySelector('.conversation-title, [class*="conversation-title" i], [class*="result-title" i], [class*="title" i]');
    if (titleEl && dateHit && dateHit.el && (titleEl === dateHit.el || titleEl.contains(dateHit.el))) {
      titleEl = null;
    }
    if (titleEl) {
      const tr = titleEl.getBoundingClientRect();
      const badgeLeftLimit = rowRect.right - (rightPx + 46 + 8);
      if (tr.width > 40 && tr.right > badgeLeftLimit) {
        const { fadeStart, fadeEnd } = computeArchivedTitleFadeMetrics({
          rowRight: rowRect.right,
          titleRight: tr.right,
          badgeRightOffset: rightPx,
          badgeWidth: 44,
          gap: 6,
          fadeWidth: 22,
        });
        row.style.setProperty('--gi-sarch-fade-start', `${fadeStart}px`);
        row.style.setProperty('--gi-sarch-fade-end', `${fadeEnd}px`);
        titleEl.setAttribute('data-gi-search-archived-title', '1');
      } else {
        titleEl.removeAttribute('data-gi-search-archived-title');
        row.style.removeProperty('--gi-sarch-fade-start');
        row.style.removeProperty('--gi-sarch-fade-end');
      }
    }
  }

  function setSearchRowArchivedState(row, archived) {
    if (!row || row.nodeType !== 1) return;
    if (archived) {
      if (row.getAttribute(SEARCH_ARCHIVED_ATTR) !== '1') {
        row.setAttribute(SEARCH_ARCHIVED_ATTR, '1');
      }
      if (!showArchived) {
        row.setAttribute('aria-hidden', 'true');
        row.setAttribute('data-gi-search-aria', '1');
        clearSearchArchivedBadgeLayout(row);
      } else {
        if (row.getAttribute('data-gi-search-aria') === '1') {
          row.removeAttribute('aria-hidden');
          row.removeAttribute('data-gi-search-aria');
        }
        syncSearchArchivedBadgeLayout(row);
        if (row.getBoundingClientRect().width < 80) {
          requestAnimationFrame(() => syncSearchArchivedBadgeLayout(row));
        }
      }
    } else if (row.hasAttribute(SEARCH_ARCHIVED_ATTR)) {
      row.removeAttribute(SEARCH_ARCHIVED_ATTR);
      clearSearchArchivedBadgeLayout(row);
      if (row.getAttribute('data-gi-search-aria') === '1') {
        row.removeAttribute('aria-hidden');
        row.removeAttribute('data-gi-search-aria');
      }
    }
  }

  function syncSearchScopeObservers(activeScopes) {
    const activeSet = new Set(activeScopes);
    for (const [scope, obs] of searchScopeObservers.entries()) {
      if (!activeSet.has(scope) || !scope.isConnected) {
        obs.disconnect();
        searchScopeObservers.delete(scope);
      }
    }
    if (!archivedKeys.size) return;
    for (const scope of activeScopes) {
      if (searchScopeObservers.has(scope) || !scope.isConnected) continue;
      let running = false;
      const obs = new MutationObserver(() => {
        if (running) return;
        running = true;
        try {
          filterArchivedInSearchScope(scope);
        } finally {
          running = false;
        }
      });
      obs.observe(scope, {
        childList: true,
        subtree: true,
        characterData: true,
        attributes: true,
        attributeFilter: ['href', 'jslog', 'data-conversation-id', 'data-id'],
      });
      searchScopeObservers.set(scope, obs);
    }
  }

  function filterArchivedInSearchScope(scope) {
    if (!scope || !scope.isConnected) return;
    const archivedHashesList = [...archivedTitleHashMap.values()];
    const activeHashesList = [...activeTitleHashSet];
    const seenRows = new Set();
    const rawCandidates = scope.querySelectorAll ? scope.querySelectorAll(SEARCH_RESULT_CANDIDATE_SEL) : [];

    for (const node of rawCandidates) {
      if (!node || node === scope || isInsideChatContent(node)) continue;
      if (sidebarRoot && sidebarRoot.contains(node)) continue;
      if (node.getAttribute(HOME_BTN_ATTR) === '1' || node.getAttribute(ARCHIVE_MENU_ITEM_ATTR) === '1' || node.getAttribute(ARCHIVE_FILTER_ROW_ATTR) === '1') continue;
      if (isMultiResultContainer(node)) continue;
      if (node.querySelector && node.querySelector('input, textarea, [role="searchbox"]')) continue;
      const r = node.getBoundingClientRect();
      // 已经因我们隐藏（display:none）导致宽高为 0 的旧行仍需复检，以免 Angular 复用该 DOM 展示未归档对话时误隐藏
      const alreadyMarked = node.getAttribute(SEARCH_ARCHIVED_ATTR) === '1';
      if (!alreadyMarked) {
        if (r.width === 0 || r.height === 0) continue;
        if (r.width <= 56 && r.height <= 56) continue;
        if (r.height < 22 || r.height > 280) continue;
      }
      if (node.querySelectorAll && node.querySelectorAll('a[href*="/app/"], a[href*="/gem/"]').length > 1) continue;

      const row = alreadyMarked ? node : (findSearchResultRowElement(node, scope) || node);
      if (!row || seenRows.has(row)) continue;
      seenRows.add(row);
    }

    // 同步复检此前标记过的行（防止 Angular 就地复用 DOM 导致已取消归档或新结果被误藏）
    if (scope.querySelectorAll) {
      for (const prev of scope.querySelectorAll(`[${SEARCH_ARCHIVED_ATTR}="1"]`)) {
        seenRows.add(prev);
      }
    }

    for (const row of seenRows) {
      const details = extractSearchRowDetails(row);
      const isArch = shouldArchiveSearchResult({
        idKey: details.idKey,
        hasExplicitId: details.hasExplicitId,
        matchedByRawId: details.hasExplicitId && details.matched,
        candidateTitles: details.candidateTitles,
        archivedKeys,
        archivedTitleHashes: archivedHashesList,
        activeTitleHashes: activeHashesList,
      });
      setSearchRowArchivedState(row, isArch);
    }
  }

  function applyArchivedToSearchScopes() {
    if (!document.body) return;
    if (!archivedKeys.size) {
      for (const obs of searchScopeObservers.values()) obs.disconnect();
      searchScopeObservers.clear();
      for (const stale of document.querySelectorAll(`[${SEARCH_ARCHIVED_ATTR}="1"]`)) {
        setSearchRowArchivedState(stale, false);
      }
      return;
    }
    const scopes = collectActiveSearchScopes();
    syncSearchScopeObservers(scopes);
    for (const scope of scopes) {
      filterArchivedInSearchScope(scope);
    }
  }

  function applyArchivedVisibility(incrementalNodes = null) {
    if (document.documentElement) {
      document.documentElement.dataset.giShowArchived = showArchived ? '1' : '0';
    }
    if (sidebarRoot && sidebarRoot.isConnected) {
      notifyLegacyTitleKeysOnce();
      const rows = new Set();
      if (incrementalNodes && incrementalNodes.length) {
        for (const node of incrementalNodes) {
          if (!node || !node.isConnected || !sidebarRoot.contains(node)) continue;
          const directRow = findConversationRowElement(node);
          if (directRow) {
            const r = directRow.getBoundingClientRect();
            if (r.top >= 110 && r.height <= 80) rows.add(directRow);
          }
          collectConversationRowsInScope(node, rows);
        }
      } else {
        activeTitleHashSet.clear();
        collectConversationRowsInScope(sidebarRoot, rows);
      }
      applyArchivedToRowSet(rows);
    }
    applyArchivedToSearchScopes();
  }

  function closeActiveOverlayMenu() {
    const backdrop = document.querySelector('.cdk-overlay-backdrop.cdk-overlay-backdrop-showing, .cdk-overlay-backdrop');
    if (backdrop && typeof backdrop.click === 'function') {
      backdrop.click();
      return;
    }
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true }));
  }

  function refreshFilterMenuArchiveRow(row) {
    if (!row) return;
    row.setAttribute('aria-checked', showArchived ? 'true' : 'false');
    const countEl = row.querySelector('[data-gi-archive-count="1"]');
    if (countEl) {
      // 仅统计当前侧边栏列表中真实匹配到的已归档对话，避免把网页端已删除的僵尸 ID 算进来
      const matched = countMatchedArchivedRows();
      countEl.textContent = matched > 0 ? String(matched) : '';
    }
  }

  /** 实测同级原生菜单项的真实文本样式、行高间距、图标中轴与文字左缘，动态精确对齐注入项 */
  function alignMenuItemToSibling(injectedEl, sampleItem, iconWidth = 18) {
    if (!injectedEl || !sampleItem || !injectedEl.isConnected || !sampleItem.isConnected) return;
    const st = getComputedStyle(sampleItem);
    const sampleBtnRect = sampleItem.getBoundingClientRect();
    const scaleX = (sampleItem.offsetWidth > 0 && sampleBtnRect.width > 0)
      ? (sampleBtnRect.width / sampleItem.offsetWidth)
      : 1;
    const scaleY = (sampleItem.offsetHeight > 0 && sampleBtnRect.height > 0)
      ? (sampleBtnRect.height / sampleItem.offsetHeight)
      : 1;

    // 使用未受弹窗缩放动画影响的真实布局高度与外边距/圆角，保证垂直行距与上方原生项完全一致
    const layoutHeight = sampleItem.offsetHeight > 0
      ? sampleItem.offsetHeight
      : (sampleBtnRect.height / (scaleY > 0.2 && scaleY < 4 ? scaleY : 1));
    if (layoutHeight >= 24 && layoutHeight <= 64) {
      const hPx = Math.round(layoutHeight * 2) / 2;
      injectedEl.style.setProperty('height', `${hPx}px`, 'important');
      injectedEl.style.setProperty('min-height', `${hPx}px`, 'important');
    }
    if (st.marginTop) injectedEl.style.setProperty('margin-top', st.marginTop, 'important');
    if (st.marginBottom) injectedEl.style.setProperty('margin-bottom', st.marginBottom, 'important');
    if (st.paddingRight) injectedEl.style.setProperty('padding-right', st.paddingRight, 'important');
    if (st.borderRadius) injectedEl.style.setProperty('border-radius', st.borderRadius, 'important');

    const iconCandidate = sampleItem.querySelector(`${ICON_ANY_QUERY_SEL}, [class*="icon" i], [class*="dot" i], [class*="indicator" i], [class*="spinner" i]`);
    let sampleIconCenterX = null;
    if (iconCandidate) {
      const ir = iconCandidate.getBoundingClientRect();
      if (ir.width > 0 && ir.height > 0) sampleIconCenterX = ir.left + ir.width / 2;
    }

    let sampleTextLeft = null;
    let sampleTextEl = null;
    const walker = document.createTreeWalker(sampleItem, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      if (!n.nodeValue || !n.nodeValue.trim()) continue;
      const p = n.parentElement;
      if (p && p.closest(ICON_ANY_QUERY_SEL)) continue;
      const range = document.createRange();
      range.selectNodeContents(n);
      const tr = range.getBoundingClientRect();
      if (tr.width > 0) {
        sampleTextLeft = tr.left;
        sampleTextEl = p || sampleItem;
        break;
      }
    }

    // 关键：从同级项内部真实文本节点所在元素（如 .mat-mdc-menu-item-text）读取字号/字重/行高/颜色，
    // 避免误读外层 <button> 默认 16px 导致「归档对话」字体偏大
    const textSt = getComputedStyle(sampleTextEl || sampleItem);
    const labelTarget = injectedEl.querySelector('[data-gi-archive-text="1"]');
    for (const target of (labelTarget ? [injectedEl, labelTarget] : [injectedEl])) {
      if (textSt.color) target.style.setProperty('color', textSt.color, 'important');
      if (textSt.fontSize) target.style.setProperty('font-size', textSt.fontSize, 'important');
      if (textSt.fontWeight) target.style.setProperty('font-weight', textSt.fontWeight, 'important');
      if (textSt.fontFamily) target.style.setProperty('font-family', textSt.fontFamily, 'important');
      if (textSt.lineHeight) target.style.setProperty('line-height', textSt.lineHeight, 'important');
      if (textSt.letterSpacing) target.style.setProperty('letter-spacing', textSt.letterSpacing, 'important');
    }

    const injRect = injectedEl.getBoundingClientRect();
    const metrics = computeMenuAlignmentMetrics({
      btnLeft: injRect.left,
      sampleIconCenterX,
      sampleTextLeft,
      iconWidth,
      scaleX,
    });
    if (metrics) {
      injectedEl.style.setProperty('padding-left', `${metrics.paddingLeft}px`, 'important');
      injectedEl.style.setProperty('gap', `${metrics.gap}px`, 'important');
    } else if (st.paddingLeft) {
      injectedEl.style.setProperty('padding-left', st.paddingLeft, 'important');
    }
  }

  function enhanceVisibleOverlayMenus() {
    const rawPanes = [...document.querySelectorAll('.cdk-overlay-pane, [role="menu"], [role="listbox"]')];
    const panes = rawPanes.filter((el) => !rawPanes.some((other) => other !== el && other.contains(el)));
    if (!panes.length) return;
    for (const pane of panes) {
      const r = pane.getBoundingClientRect();
      if (r.width < 60 || r.height < 40) continue;
      const menuRoot = pane.querySelector('.mat-mdc-menu-content, [role="menu"], [role="listbox"], .mat-mdc-menu-panel') || pane;
      const rawItems = [...menuRoot.querySelectorAll('[role="menuitem"], [role="menuitemradio"], [role="option"], button.mat-mdc-menu-item, button, a')]
        .filter((el) => el.getAttribute(ARCHIVE_MENU_ITEM_ATTR) !== '1' && el.getAttribute(ARCHIVE_FILTER_ROW_ATTR) !== '1');
      if (rawItems.length < 2) continue;
      const texts = rawItems.map((el) => extractCleanControlText(el)).filter(Boolean);
      const icons = rawItems.map((el) => readIconText(el.querySelector(ICON_FONT_QUERY_SEL))).filter(Boolean);

      // 1. 对话项「⋮」菜单：始终位于「删除」正上方，并严格校验触发按钮仍处于展开态以防跨对话串台
      if (isConversationActionMenu(texts, icons)) {
        const resolved = resolveConversationMenuTarget({
          lastTarget: lastConvMenuTarget,
          now: Date.now(),
          currentPathname: window.location.pathname,
        });
        const freshTarget = resolved.target;
        const targetKeys = resolved.keys;
        const primaryKey = resolved.primaryKey;

        const alreadyArchived = Boolean(
          primaryKey && (
            isRowArchived(targetKeys)
            || (freshTarget && freshTarget.isArchived)
            || (freshTarget && freshTarget.row && freshTarget.row.isConnected && freshTarget.row.getAttribute('data-gi-archived') === '1')
          ),
        );
        const stateSig = `${primaryKey || 'none'}|${alreadyArchived ? '1' : '0'}`;
        const deleteItem = rawItems.find((el) => {
          const icName = readIconText(el.querySelector(ICON_FONT_QUERY_SEL)).toLowerCase();
          return icName === 'delete' || icName === 'delete_outline' || /^删除$|^刪除$|^削除$|^delete$/i.test(extractCleanControlText(el));
        });
        const sampleItem = rawItems.find((el) => /^重命名$|^重新命名$|^名前を変更$|^rename$|^固定$|^釘選$|^pin$/i.test(extractCleanControlText(el))) || deleteItem || rawItems[0];

        let btn = menuRoot.querySelector(`[${ARCHIVE_MENU_ITEM_ATTR}="1"]`);
        if (btn && btn.getAttribute('data-gi-state-sig') !== stateSig) {
          btn.remove();
          btn = null;
        }
        if (!btn) {
          btn = document.createElement('button');
          btn.type = 'button';
          btn.setAttribute('role', 'menuitem');
          btn.setAttribute(ARCHIVE_MENU_ITEM_ATTR, '1');
          btn.setAttribute('data-gi-state-sig', stateSig);
          btn.appendChild(createArchiveSvgElement(document, alreadyArchived));
          const labelSpan = document.createElement('span');
          labelSpan.setAttribute('data-gi-archive-text', '1');
          labelSpan.textContent = alreadyArchived ? '取消归档' : '归档对话';
          btn.appendChild(labelSpan);

          btn.addEventListener('click', (e) => {
            e.preventDefault();
            e.stopPropagation();
            if (!primaryKey) {
              ipcRenderer.send('gemini:toast', { message: '请先点开该对话后再归档（打开后可识别唯一对话 ID）', level: 'warn' });
              closeActiveOverlayMenu();
              return;
            }
            if (alreadyArchived) {
              for (const k of targetKeys) {
                if (k && k.startsWith('id:')) {
                  archivedKeys.delete(k);
                  archivedTitleHashMap.delete(k);
                }
              }
              archivedKeys.delete(primaryKey);
              archivedTitleHashMap.delete(primaryKey);
              if (freshTarget && freshTarget.row && freshTarget.row.isConnected) {
                freshTarget.row.setAttribute('data-gi-archived', '0');
                syncArchivedTitleFade(freshTarget.row, false);
              }
              ipcRenderer.send('gemini:toast', { message: '已取消归档，对话已恢复到列表', level: 'info' });
            } else {
              archivedKeys.add(primaryKey);
              const archTitle = (freshTarget && freshTarget.title)
                || (freshTarget && freshTarget.row && freshTarget.row.isConnected ? extractRowIdentifiers(freshTarget.row).title : '')
                || '';
              const archHash = hashArchiveTitle(archTitle);
              if (archHash) archivedTitleHashMap.set(primaryKey, archHash);
              if (freshTarget && freshTarget.row && freshTarget.row.isConnected) {
                freshTarget.row.setAttribute('data-gi-archived', '1');
                syncArchivedTitleFade(freshTarget.row, true);
              }
              ipcRenderer.send('gemini:toast', { message: '已在本机归档隐藏，可在筛选菜单打开「归档」查看', level: 'success' });
            }
            // 仅持久化稳定 id: 键及不可逆标题哈希（绝不明文存标题），同步清理旧版 title: 键
            const cleanIds = [...archivedKeys].filter((k) => k.startsWith('id:'));
            archivedKeys = new Set(cleanIds);
            lastConvMenuTarget = null;
            ipcRenderer.send('gemini:save-archived-conversations', {
              ids: cleanIds,
              titleHashes: serializeArchivedTitleHashes(),
            });
            applyArchivedVisibility();
            closeActiveOverlayMenu();
          });
        }

        if (deleteItem && deleteItem.parentElement) {
          if (btn.parentElement !== deleteItem.parentElement || btn.nextElementSibling !== deleteItem) {
            deleteItem.parentElement.insertBefore(btn, deleteItem);
          }
        } else if (!btn.isConnected) {
          menuRoot.appendChild(btn);
        }

        alignMenuItemToSibling(btn, sampleItem, 18);
        requestAnimationFrame(() => alignMenuItemToSibling(btn, sampleItem, 18));
        setTimeout(() => alignMenuItemToSibling(btn, sampleItem, 18), 130);
        continue;
      }

      // 2. 侧边栏「▽ 筛选」菜单：在底部紧接注入「归档」开关（与上方选项保持一致的行高、间距、字号与对齐）
      if (isSidebarFilterMenu(texts, icons)) {
        const iconSel = ICON_ANY_QUERY_SEL;
        const sampleItem = rawItems.find((el) => el.querySelector(iconSel) && /^需要注意|^進行中|^进行中|^全部|^要確認|^すべて|^needs?\s+attention|^in\s+progress|^all/i.test(extractCleanControlText(el)))
          || rawItems.find((el) => el.querySelector(iconSel))
          || rawItems[rawItems.length - 1];
        const staleSep = menuRoot.querySelector('[data-gi-archive-sep="1"]');
        if (staleSep) staleSep.remove();
        const existing = menuRoot.querySelector(`[${ARCHIVE_FILTER_ROW_ATTR}="1"]`);
        if (existing) {
          refreshFilterMenuArchiveRow(existing);
          alignMenuItemToSibling(existing, sampleItem, 16);
          continue;
        }
        const lastNative = rawItems[rawItems.length - 1];
        const host = (lastNative && lastNative.parentElement) || menuRoot;

        const row = document.createElement('button');
        row.type = 'button';
        row.setAttribute('role', 'switch');
        row.setAttribute(ARCHIVE_FILTER_ROW_ATTR, '1');
        row.setAttribute('aria-checked', showArchived ? 'true' : 'false');

        row.appendChild(createArchiveSvgElement(document, false));

        const labelWrap = document.createElement('span');
        labelWrap.setAttribute('data-gi-archive-label', '1');
        const labelText = document.createElement('span');
        labelText.setAttribute('data-gi-archive-text', '1');
        labelText.textContent = '归档';
        const countBadge = document.createElement('span');
        countBadge.setAttribute('data-gi-archive-count', '1');
        const matchedCount = countMatchedArchivedRows();
        countBadge.textContent = matchedCount > 0 ? String(matchedCount) : '';
        labelWrap.appendChild(labelText);
        labelWrap.appendChild(countBadge);
        row.appendChild(labelWrap);

        const sw = document.createElement('span');
        sw.setAttribute('data-gi-archive-switch', '1');
        const knob = document.createElement('span');
        knob.setAttribute('data-gi-archive-knob', '1');
        sw.appendChild(knob);
        row.appendChild(sw);

        row.addEventListener('click', (e) => {
          e.preventDefault();
          e.stopPropagation();
          showArchived = !showArchived;
          refreshFilterMenuArchiveRow(row);
          ipcRenderer.send('gemini:save-show-archived', showArchived);
          applyArchivedVisibility();
          if (showArchived) requestAnimationFrame(applyArchivedVisibility);
        });

        if (lastNative && lastNative.parentElement === host) {
          host.insertBefore(row, lastNative.nextSibling);
        } else {
          host.appendChild(row);
        }
        alignMenuItemToSibling(row, sampleItem, 16);
        requestAnimationFrame(() => alignMenuItemToSibling(row, sampleItem, 16));
        setTimeout(() => alignMenuItemToSibling(row, sampleItem, 16), 130);
      }
    }
  }

  /**
   * 拦截账号卡片以及左侧栏「更多 / 设置」按钮点击，转为 0ms 秒开的本地原生扁平浮层；
   * 同时记录对话项「⋮」点击目标与筛选菜单点击，实时注入「归档对话」与「归档」开关。
   */
  function onDocumentClickCapture(event) {
    if (bypassNextIntercept) {
      bypassNextIntercept = false;
      return;
    }
    if (!event.isTrusted || event.button !== 0 || event.metaKey || event.ctrlKey) return;
    const rawTarget = event.target;
    if (!rawTarget || rawTarget.nodeType !== 1) return;
    const trigger = rawTarget.closest('button, a, [role="button"], [role="listitem"]');
    if (!trigger || trigger.getAttribute(HOME_BTN_ATTR) === '1'
      || trigger.getAttribute(ARCHIVE_MENU_ITEM_ATTR) === '1'
      || trigger.getAttribute(ARCHIVE_FILTER_ROW_ATTR) === '1'
      || isInsideChatContent(trigger)) return;

    const ariaLabel = trigger.getAttribute('aria-label') || '';
    const title = trigger.getAttribute('title') || '';
    const href = trigger.getAttribute('href') || '';
    const text = (trigger.innerText || trigger.textContent || '').trim();
    const cleanText = extractCleanControlText(trigger);
    const iconNode = trigger.querySelector(ICON_FONT_QUERY_SEL);
    const iconText = readIconText(iconNode);
    const img = trigger.querySelector('img');
    const avatarUrl = img ? (img.currentSrc || img.src || '') : '';
    const hasAvatarImg = Boolean(img && /googleusercontent\.com/i.test(avatarUrl));
    const rect = trigger.getBoundingClientRect();
    const inSidebar = Boolean(sidebarRoot && sidebarRoot.contains(trigger));
    const sbRect = sidebarRoot && sidebarRoot.isConnected ? sidebarRoot.getBoundingClientRect() : null;
    const inTopSidebarZone = Boolean(rect.top < 110 && rect.left < (sbRect ? Math.max(360, sbRect.right + 40) : 360));
    const inSidebarFooter = Boolean(inSidebar && rect.bottom >= window.innerHeight - 120);

    // 优先判断是否点击了对话行内的「⋮」按钮（无论其 aria-label 是否叫「更多选项 / more options」），绝不被「更多」浮层误劫持
    const convRow = inSidebar ? findConversationRowElement(trigger) : null;
    const inConversationRow = Boolean(
      convRow && (
        (convRow.matches && convRow.matches('a[href*="/app/"], a[href*="/gem/"]'))
        || (convRow.querySelector && convRow.querySelector('a[href*="/app/"], a[href*="/gem/"]'))
      ),
    );
    const isFilterBtn = /filter|筛选|篩選/i.test(`${ariaLabel} ${title} ${iconText}`);
    const isFooterSettingsBtn = isSidebarMoreOrSettingsTrigger({
      text, cleanText, ariaLabel, title, iconText, inSidebar, inConversationRow,
    }) || isAccountTrigger({ ariaLabel, title, href, hasAvatarImg, inSidebarFooter, text });

    const isConvRowDots = Boolean(
      inSidebar && sbRect && !isFooterSettingsBtn
      && rect.top > 110
      && rect.width <= 48 && rect.height <= 48
      && !cleanText
      && (inConversationRow || rect.left > sbRect.left + sbRect.width * 0.48),
    );
    if (isConvRowDots) {
      if (!isFilterBtn) {
        const row = convRow || findConversationRowElement(trigger);
        if (row) {
          const info = extractRowIdentifiers(row);
          lastConvMenuTarget = {
            ...info,
            row,
            triggerEl: trigger,
            isArchived: row.getAttribute('data-gi-archived') === '1' || isRowArchived(info.keys),
            at: Date.now(),
          };
        }
      }
      requestAnimationFrame(enhanceVisibleOverlayMenus);
      setTimeout(enhanceVisibleOverlayMenus, 50);
      setTimeout(enhanceVisibleOverlayMenus, 150);
      return;
    }

    // 若点击的是侧边栏筛选「▽」按钮，等待筛选菜单展开后注入「归档」开关
    if (inSidebar && (/filter|筛选|篩選/i.test(`${ariaLabel} ${title} ${iconText}`) || (sbRect && rect.top > 100 && rect.top < 420 && rect.width <= 46 && rect.height <= 46 && rect.left > sbRect.left + sbRect.width * 0.55))) {
      requestAnimationFrame(enhanceVisibleOverlayMenus);
      setTimeout(enhanceVisibleOverlayMenus, 50);
      setTimeout(enhanceVisibleOverlayMenus, 150);
    }

    // 点击「搜索」等侧边栏顶部图标按钮后，主动复检图标字体保护并同步隐藏搜索框中的已归档对话
    if ((inSidebar || inTopSidebarZone) && isSearchTrigger({ ariaLabel, title, text, iconText })) {
      const guardSearchIcons = () => {
        protectIconFonts(trigger);
        if (sidebarRoot && sidebarRoot.isConnected) protectIconFonts(sidebarRoot);
        for (const pane of document.querySelectorAll('.cdk-overlay-pane, [role="dialog"], mat-dialog-container, search-dialog, search-results')) {
          protectIconFonts(pane);
        }
        applyArchivedToSearchScopes();
        ensureSidebarHomeButton();
      };
      requestAnimationFrame(guardSearchIcons);
      setTimeout(guardSearchIcons, 80);
      setTimeout(guardSearchIcons, 240);
      setTimeout(guardSearchIcons, 520);
    }

    // 若点击的是「关闭/展开边栏」按钮，先协调自定义宽度状态（收起时释放覆盖、展开后自动恢复）并同步分界线
    if ((inSidebar || inTopSidebarZone) && isSidebarToggleTrigger(readButtonTriggerInfo(trigger))) {
      const wasExpanded = isGeminiSidenavExpanded();
      if (wasExpanded) {
        sidebarUserCollapsed = true;
        collapseClickedAt = Date.now();
        clearSidebarWidthOverride();
        hideHomeButton();
      } else {
        sidebarUserCollapsed = false;
        collapseClickedAt = 0;
      }
      const syncAfterToggle = () => {
        if (!sidebarUserCollapsed) syncSavedSidebarWidth();
        ensureSidebarHomeButton();
        scheduleThemeSample();
      };
      requestAnimationFrame(syncAfterToggle);
      setTimeout(syncAfterToggle, 90);
      setTimeout(syncAfterToggle, 260);
      setTimeout(syncAfterToggle, 440);
      return;
    }

    if (prefs.nativeAccountPopover === false) return;

    const anchorRect = {
      left: Math.round(rect.left),
      top: Math.round(rect.top),
      right: Math.round(rect.right),
      bottom: Math.round(rect.bottom),
      width: Math.round(rect.width),
      height: Math.round(rect.height),
    };

    if (isAccountTrigger({ ariaLabel, title, href, hasAvatarImg, inSidebarFooter, text })) {
      event.preventDefault();
      event.stopPropagation();
      event.stopImmediatePropagation();
      lastAccountTriggerEl = trigger;
      const profile = parseAccountProfile({ ariaLabel, text, avatarUrl });
      ipcRenderer.send('gemini:open-account-popover', { mode: 'account', anchorRect, profile });
      return;
    }

    const hasPopup = Boolean(
      trigger.getAttribute('aria-haspopup')
      || trigger.hasAttribute('aria-expanded')
      || /menu-trigger/i.test(String(trigger.className || '')),
    );
    const popoverMode = classifySidebarPopoverTrigger({
      text, cleanText, ariaLabel, title, iconText, inSidebar, hasPopup, inConversationRow,
    });
    if (popoverMode) {
      event.preventDefault();
      event.stopPropagation();
      event.stopImmediatePropagation();
      lastMoreTriggerEl = trigger;
      ipcRenderer.send('gemini:open-account-popover', {
        mode: popoverMode,
        anchorRect,
        triggerLabel: cleanText || ariaLabel || title || '更多',
      });
    }
  }

  ipcRenderer.on('gemini:open-web-account-widget', () => {
    if (lastAccountTriggerEl && lastAccountTriggerEl.isConnected) {
      bypassNextIntercept = true;
      lastAccountTriggerEl.click();
    }
  });

  ipcRenderer.on('gemini:open-web-more-menu', () => {
    if (lastMoreTriggerEl && lastMoreTriggerEl.isConnected) {
      bypassNextIntercept = true;
      lastMoreTriggerEl.click();
    }
  });

  ipcRenderer.on('gemini:toggle-sidebar', () => {
    triggerWebSidebarToggle();
  });

  ipcRenderer.on('gemini:open-search', () => {
    triggerWebSearch();
  });

  ipcRenderer.on('gemini:route-changed', () => {
    const syncAfterRoute = () => {
      if (!sidebarRoot || !sidebarRoot.isConnected) {
        const found = findSidebar();
        if (found) attachSidebar(found);
      }
      syncMovedSidebarTopButtons();
      scheduleThemeSample();
    };
    requestAnimationFrame(syncAfterRoute);
    setTimeout(syncAfterRoute, 180);
    setTimeout(syncAfterRoute, 450);
  });

  /** 接收主进程根据实际 zoom 算出的精确窗口分界线像素列，确保上下分界线 0px 错位 */
  ipcRenderer.on('gemini:divider-align', (_e, info) => {
    if (!info || typeof info !== 'object') return;
    if (Number(info.zoom) > 0) currentZoom = Number(info.zoom);
    applyExactDividerPosition(Number(info.windowSideWidth) || 0, lastDark);
    throttle('homebtn', ensureSidebarHomeButton, 60);
  });

  function opaqueBackgroundAt(x, y) {
    const stack = typeof document.elementsFromPoint === 'function'
      ? document.elementsFromPoint(x, y)
      : [document.elementFromPoint(x, y)].filter(Boolean);
    for (const node of stack) {
      if (!node || node.nodeType !== 1) continue;
      if (node.hasAttribute('data-gi-divider') || node.getAttribute(HOME_BTN_ATTR) === '1') continue;
      const c = parseRgb(getComputedStyle(node).backgroundColor);
      if (c && c.a >= 0.9) return { el: node, color: c };
    }
    const body = document.body && parseRgb(getComputedStyle(document.body).backgroundColor);
    return body && body.a >= 0.9 ? { el: document.body, color: body } : null;
  }

  /** 在 rect.right 附近 ±4px 按 0.5px 步进精确扫描色界，找到侧边栏底色与主对话区底色的真实分界坐标 */
  function refineSeamX(rawRight, sideKey, mainKey) {
    if (!sideKey || !mainKey || sideKey === mainKey) return rawRight;
    const start = Math.max(40, Math.floor(rawRight) - 4);
    const end = Math.min(window.innerWidth - 2, Math.ceil(rawRight) + 4);
    for (let x = start; x <= end; x += 0.5) {
      const hit = opaqueBackgroundAt(x, 12);
      if (hit && toRgbString(hit.color) === mainKey) {
        return x;
      }
    }
    return rawRight;
  }

  function findSidebar() {
    const w = window.innerWidth;
    const h = window.innerHeight;
    if (w < 560 || h < 200) return null;

    const maxAllowed = Math.min(w * 0.62, SIDEBAR_WIDTH_MAX + 40);
    const probePoints = [
      [16, Math.round(h * 0.55)],
      [24, Math.round(h * 0.25)],
      [16, Math.round(h * 0.78)],
    ];
    for (const [px, py] of probePoints) {
      let el = document.elementFromPoint(px, py);
      let found = null;
      while (el && el !== document.body && el !== document.documentElement) {
        const r = el.getBoundingClientRect();
        // 跳过 display:contents / display:inline 的 0 宽高 Angular 宿主元素，确保爬升到真正的最外层侧边栏容器
        if (r.width === 0 && r.height === 0) {
          el = el.parentElement;
          continue;
        }
        if (r.left <= 2 && r.width >= 48 && r.width <= maxAllowed && r.height >= h * 0.7) {
          found = el;
        } else if (found && r.width > maxAllowed) {
          break;
        }
        el = el.parentElement;
      }
      if (found) return found;
    }

    const semantic = document.querySelector('bard-sidenav, side-navigation-v2, side-navigation-content, nav[aria-label], [role="navigation"]');
    if (semantic) {
      const r = semantic.getBoundingClientRect();
      if (r.left <= 2 && r.width >= 48 && r.width <= maxAllowed && r.height >= h * 0.6) {
        return semantic;
      }
    }
    return null;
  }

  function isSidebarCollapsed(root) {
    if (!root || !root.isConnected) return true;
    const r = root.getBoundingClientRect();
    if (r.width < 150 || r.right < 150) return true;
    const st = getComputedStyle(root);
    if (st.visibility === 'hidden' || st.display === 'none') return true;
    const cls = typeof root.className === 'string' ? root.className : '';
    if (/\b(?:collapsed|mat-drawer-closed)\b/i.test(cls)) return true;
    return false;
  }

  /**
   * 首次调节侧边栏宽度前，自动识别并标记：
   *  1. 侧边栏内部与侧栏等宽的容器（data-gi-sb-fill="1"），拖拽时跟随伸缩不留白、不裁剪；
   *  2. 右侧主内容区的偏移方式（margin-left / padding-left / left / parent grid），与侧栏联动缩放。
   */
  function captureSidebarLayoutMetrics() {
    if (!sidebarRoot || !sidebarRoot.isConnected || isSidebarCollapsed(sidebarRoot)) return;
    const sbRect = sidebarRoot.getBoundingClientRect();
    const origW = sbRect.width;
    if (origW < 150) return;

    // 标记侧边栏内部占满宽度的结构层（如 side-navigation-v2 / mat-drawer-inner-container / 历史列表容器）
    const descendants = sidebarRoot.querySelectorAll('div, nav, section, aside, side-navigation-v2, side-navigation-content, .mat-drawer-inner-container, [class*="sidenav"], [class*="sidebar"]');
    for (const el of descendants) {
      if (el.getAttribute(HOME_BTN_ATTR) === '1') continue;
      const r = el.getBoundingClientRect();
      if (r.width >= origW * 0.88 && r.width <= origW + 6 && r.height >= 40) {
        el.setAttribute('data-gi-sb-fill', '1');
      }
    }

    if (sidebarLayoutCaptured) return;
    sidebarLayoutCaptured = true;

    const pane = (mainRoot && mainRoot.isConnected && !isInsideOrContainsSidebar(mainRoot)) ? mainRoot : findMainPane();
    if (pane) {
      attachMainPane(pane);
      const cs = getComputedStyle(pane);
      if (Math.abs((parseFloat(cs.marginLeft) || 0) - origW) <= 10) {
        pane.setAttribute('data-gi-main-shift', 'margin');
      } else if (Math.abs((parseFloat(cs.paddingLeft) || 0) - origW) <= 10) {
        pane.setAttribute('data-gi-main-shift', 'padding');
      } else if (cs.position !== 'static' && Math.abs((parseFloat(cs.left) || 0) - origW) <= 10) {
        pane.setAttribute('data-gi-main-shift', 'left');
      }
    }

    const parent = sidebarRoot.parentElement;
    if (parent && parent !== document.body) {
      const pcs = getComputedStyle(parent);
      if (pcs.display && pcs.display.includes('grid')) {
        const tracks = String(pcs.gridTemplateColumns || '').trim().split(/\s+/);
        if (tracks.length === 2 && Math.abs((parseFloat(tracks[0]) || 0) - origW) <= 10) {
          parent.setAttribute('data-gi-grid-host', '1');
        }
      }
    }
  }

  function clearSidebarWidthOverride() {
    const root = document.documentElement;
    if (!root) return;
    root.dataset.giSbResized = '0';
    root.style.removeProperty('--gi-sb-width');
  }

  function applyCustomSidebarWidth(widthPx) {
    const root = document.documentElement;
    if (!root) return;
    if (widthPx === null || widthPx === undefined || sidebarUserCollapsed || !sidebarRoot || !sidebarRoot.isConnected) {
      clearSidebarWidthOverride();
      return;
    }
    const clamped = clampSidebarWidth(widthPx, window.innerWidth);
    if (!clamped) {
      clearSidebarWidthOverride();
      return;
    }
    captureSidebarLayoutMetrics();
    root.style.setProperty('--gi-sb-width', `${clamped}px`);
    root.dataset.giSbResized = '1';
  }

  function syncSavedSidebarWidth() {
    if (isDraggingDivider) return;
    if (customSidebarWidth === null || sidebarUserCollapsed) {
      clearSidebarWidthOverride();
      return;
    }
    if (!sidebarRoot || !sidebarRoot.isConnected) return;
    // 若页面当前处于收起态，不强行撑开；仅在展开态下应用用户保存的宽度
    if (document.documentElement.dataset.giSbResized !== '1' && isSidebarCollapsed(sidebarRoot)) {
      return;
    }
    applyCustomSidebarWidth(customSidebarWidth);
  }

  function attachSidebar(root) {
    if (sidebarRoot === root) return;
    if (sidebarRoot && sidebarRoot.isConnected) {
      sidebarRoot.removeAttribute('data-gi-sidebar');
    }
    if (sidebarObserver) {
      sidebarObserver.disconnect();
      sidebarObserver = null;
    }
    if (sidebarResizeObserver) {
      sidebarResizeObserver.disconnect();
      sidebarResizeObserver = null;
    }
    sidebarRoot = root;
    sidebarLayoutCaptured = false;
    if (!sidebarRoot) return;

    sidebarRoot.setAttribute('data-gi-sidebar', '1');
    syncSavedSidebarWidth();
    // 侧边栏变更已由根节点 rAF 合并观察者统一增量处理，避免 600+ 对话时反复全量扫描卡顿主线程
    applyArchivedVisibility();

    if (typeof ResizeObserver === 'function') {
      sidebarResizeObserver = new ResizeObserver(() => {
        if (!isDraggingDivider) {
          scheduleThemeSample();
          throttle('homebtn', ensureSidebarHomeButton, 80);
        }
      });
      sidebarResizeObserver.observe(sidebarRoot);
    }

    if (bootstrapTimer) {
      clearInterval(bootstrapTimer);
      bootstrapTimer = null;
    }
  }

  function attachHeaderObserver() {
    if (chromeObserver) return;
    const header = document.querySelector('header, bard-mode-switcher, top-bar-actions, [role="banner"]');
    const target = header && header.parentElement ? header.parentElement : header;
    if (!target || target === document.body || target === document.documentElement) return;
    chromeObserver = new MutationObserver(() => throttle('promo', markDownloadAppPromos, 260));
    chromeObserver.observe(target, { childList: true, subtree: true });
  }

  function ensureDividerEl() {
    if (!document.body) return null;
    if (!divider || !divider.isConnected) {
      divider = document.createElement('div');
      divider.setAttribute('role', 'separator');
      divider.setAttribute('aria-orientation', 'vertical');
      divider.setAttribute('aria-label', '拖动调节侧边栏宽度（双击恢复默认）');
      divider.setAttribute('title', '左右拖动调节侧边栏宽度（双击恢复默认）');
      divider.setAttribute('data-gi-divider', '');
      divider.setAttribute('data-gi-resizable', '0');

      const finishDrag = (e) => {
        if (!isDraggingDivider) return;
        isDraggingDivider = false;
        if (dragRaf) {
          cancelAnimationFrame(dragRaf);
          dragRaf = 0;
        }
        if (pendingDragWidth !== null) {
          customSidebarWidth = pendingDragWidth;
          applyCustomSidebarWidth(customSidebarWidth);
          pendingDragWidth = null;
        }
        document.documentElement.dataset.giSbDragging = '0';
        divider.removeAttribute('data-gi-dragging');
        if (e && typeof divider.releasePointerCapture === 'function') {
          try {
            divider.releasePointerCapture(e.pointerId);
          } catch {
            // ignore
          }
        }
        if (customSidebarWidth !== null) {
          ipcRenderer.send('gemini:save-sidebar-width', customSidebarWidth);
        }
        scheduleThemeSample();
        ensureSidebarHomeButton();
      };

      divider.addEventListener('pointerdown', (e) => {
        if (e.button !== 0) return;
        if (divider.getAttribute('data-gi-resizable') !== '1') return;
        if (!sidebarRoot || !sidebarRoot.isConnected || isSidebarCollapsed(sidebarRoot)) return;
        e.preventDefault();
        e.stopPropagation();
        sidebarUserCollapsed = false;
        captureSidebarLayoutMetrics();
        dragStartX = e.clientX;
        dragStartWidth = sidebarRoot.getBoundingClientRect().width;
        isDraggingDivider = true;
        pendingDragWidth = null;
        document.documentElement.dataset.giSbDragging = '1';
        divider.setAttribute('data-gi-dragging', '1');
        if (typeof divider.setPointerCapture === 'function') {
          try {
            divider.setPointerCapture(e.pointerId);
          } catch {
            // ignore
          }
        }
      });

      divider.addEventListener('pointermove', (e) => {
        if (!isDraggingDivider) return;
        const nextW = clampSidebarWidth(dragStartWidth + (e.clientX - dragStartX), window.innerWidth);
        if (!nextW) return;
        pendingDragWidth = nextW;
        if (dragRaf) return;
        dragRaf = requestAnimationFrame(() => {
          dragRaf = 0;
          if (!isDraggingDivider || pendingDragWidth === null) return;
          customSidebarWidth = pendingDragWidth;
          pendingDragWidth = null;
          applyCustomSidebarWidth(customSidebarWidth);
          applyExactDividerPosition(customSidebarWidth, lastDark);
          ensureSidebarHomeButton();
        });
      });

      divider.addEventListener('pointerup', finishDrag);
      divider.addEventListener('pointercancel', finishDrag);

      divider.addEventListener('dblclick', (e) => {
        if (divider.getAttribute('data-gi-resizable') !== '1') return;
        e.preventDefault();
        e.stopPropagation();
        customSidebarWidth = null;
        sidebarUserCollapsed = false;
        clearSidebarWidthOverride();
        ipcRenderer.send('gemini:save-sidebar-width', null);
        requestAnimationFrame(() => {
          scheduleThemeSample();
          ensureSidebarHomeButton();
        });
        setTimeout(() => { scheduleThemeSample(); ensureSidebarHomeButton(); }, 180);
      });

      document.body.appendChild(divider);
    }
    return divider;
  }

  function applyExactDividerPosition(windowSideWidth, isDark) {
    const el = ensureDividerEl();
    if (!el) return;
    const visible = windowSideWidth >= 48;
    const resizable = windowSideWidth >= 150 && !sidebarUserCollapsed;
    const geom = alignedDividerGeometry(windowSideWidth, currentZoom);
    el.setAttribute('data-gi-resizable', resizable ? '1' : '0');
    const dividerColor = antigravityDividerColor(isDark);
    const accentColor = isDark ? '#5b9aff' : '#0b57d0';
    if (document.documentElement) {
      document.documentElement.style.setProperty('--gi-divider-color', dividerColor);
      document.documentElement.style.setProperty('--gi-sash-accent', accentColor);
    }
    const next = !visible
      ? { display: 'none' }
      : {
        display: 'block',
        // 展开态热区宽 8px 且 ::before 1px 细线位于 left:3px，因此容器 left = (seam - 1) - 3 = seam - 4
        left: `${resizable ? (geom.leftPx - 3) : geom.leftPx}px`,
      };
    for (const [prop, value] of Object.entries(next)) {
      if (el.style.getPropertyValue(prop) !== value) {
        el.style.setProperty(prop, value, 'important');
      }
    }
  }

  function sampleTheme() {
    const w = window.innerWidth;
    if (!w || !document.body) return;
    const mainSamples = [0.55, 0.72, 0.88]
      .map((f) => opaqueBackgroundAt(Math.round(w * f), 12))
      .filter(Boolean);
    const mainKey = mostCommon(mainSamples.map((s) => toRgbString(s.color)));
    if (!mainKey) return;
    const main = parseRgb(mainKey);
    const isDark = luminance(main) < 0.35;
    lastDark = isDark;

    let side = main;
    let sideWidth = 0;
    const root = (sidebarRoot && sidebarRoot.isConnected) ? sidebarRoot : findSidebar();
    if (root) {
      attachSidebar(root);
      if (sidebarUserCollapsed && !isSidebarCollapsed(root) && Date.now() - collapseClickedAt > 650) {
        sidebarUserCollapsed = false;
        syncSavedSidebarWidth();
      }
      const r = root.getBoundingClientRect();
      if (r.width >= 48) {
        const s = opaqueBackgroundAt(Math.min(24, Math.max(4, r.width / 2)), 12);
        if (s) side = s.color;
        const sideKey = toRgbString(side);
        sideWidth = refineSeamX(r.right, sideKey, mainKey);
      }
    }
    lastSeamCssX = sideWidth;
    // 先按当前已知 zoom 立即对齐，主进程回传精确 windowSideWidth 后再校准
    applyExactDividerPosition(Math.round(sideWidth * currentZoom), isDark);

    const payload = {
      main: toRgbString(main),
      side: toRgbString(side),
      sideWidth,
      dark: isDark,
    };
    const key = JSON.stringify(payload);
    if (key !== lastSent) {
      lastSent = key;
      ipcRenderer.send('gemini:page-theme', payload);
    }
  }

  function chatFontSize() {
    const selectors = [
      'message-content p', 'message-content li', '.markdown p', 'user-query p', '.query-text',
      '[class*="query-text"]', 'rich-textarea [contenteditable="true"]', 'div[role="textbox"][contenteditable="true"]',
    ];
    for (const sel of selectors) {
      const el = document.querySelector(sel);
      if (el && el.offsetParent !== null) {
        const size = parseFloat(getComputedStyle(el).fontSize);
        if (size >= 12 && size <= 24) return size;
      }
    }
    return 16;
  }

  function isIconLike(el, style) {
    const tag = el.tagName.toLowerCase();
    if (tag.includes('icon') || tag === 'svg' || el.closest('svg')) return true;
    if (el.getAttribute('data-gi-icon') === '1' || el.hasAttribute('fonticon') || el.hasAttribute('data-mat-icon-name')) return true;
    if (el.getAttribute('role') === 'img') return true;
    if (el.closest && el.closest(`${ICON_ANY_QUERY_SEL}, [mat-icon-button], .mat-mdc-icon-button, .mdc-icon-button, .mat-icon-button`)) return true;
    if (ICON_HINT_RE.test(style.fontFamily)) return true;
    return typeof el.className === 'string' && ICON_HINT_RE.test(el.className);
  }

  function textLeaves(root) {
    const out = [];
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
      acceptNode: (n) => (n.nodeValue && n.nodeValue.trim() ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT),
    });
    const seen = new Set();
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const el = n.parentElement;
      if (el && !seen.has(el)) {
        seen.add(el);
        out.push(el);
      }
    }
    return out;
  }

  function restoreProp(el, prop, value, priority) {
    el.style.removeProperty(prop);
    if (value) el.style.setProperty(prop, value, priority);
  }

  function restoreElement(el) {
    const o = original.get(el);
    if (!o) return;
    restoreProp(el, 'font-size', o.inlineSize, o.inlineSizePriority);
    restoreProp(el, 'line-height', o.inlineLineHeight, o.inlineLineHeightPriority);
    touched.delete(el);
  }

  function restoreAllTouched() {
    for (const el of [...touched]) restoreElement(el);
    cachedChatSize = null;
    cachedItemSize = null;
  }

  function applySidebarFont(forceAll) {
    ensureInjectedStyle();
    if (!sidebarRoot || !sidebarRoot.isConnected) {
      const found = findSidebar();
      if (found) attachSidebar(found);
    }
    if (!sidebarRoot) return;

    if (prefs.sidebarFont === 'off' || prefs.sidebarFont === 'custom') {
      if (touched.size) restoreAllTouched();
      return;
    }

    if (forceAll) {
      restoreAllTouched();
    } else {
      for (const el of [...touched]) {
        if (!el.isConnected) touched.delete(el);
      }
    }

    const leaves = textLeaves(sidebarRoot);
    const pending = [];
    const allSizes = [];
    for (const el of leaves) {
      let o = original.get(el);
      if (!o) {
        const style = getComputedStyle(el);
        if (isIconLike(el, style)) {
          original.set(el, { skip: true });
          continue;
        }
        const size = parseFloat(style.fontSize);
        if (!(size > 0)) continue;
        o = {
          skip: false,
          size,
          lineHeight: style.lineHeight,
          inlineSize: el.style.getPropertyValue('font-size'),
          inlineSizePriority: el.style.getPropertyPriority('font-size'),
          inlineLineHeight: el.style.getPropertyValue('line-height'),
          inlineLineHeightPriority: el.style.getPropertyPriority('line-height'),
        };
        original.set(el, o);
      }
      if (o.skip) continue;
      allSizes.push(o.size);
      if (forceAll || !touched.has(el)) {
        pending.push({ el, o });
      }
    }
    if (!pending.length) return;

    if (cachedChatSize === null) cachedChatSize = chatFontSize();
    if (cachedItemSize === null || forceAll) {
      cachedItemSize = mostCommon(allSizes);
    }
    const chat = cachedChatSize;
    const k = sidebarScale(prefs.sidebarFont, chat, cachedItemSize);
    if (k === 1) return;

    for (const { el, o } of pending) {
      const size = scaledSize(o.size, k, chat);
      if (size !== o.size) {
        el.style.setProperty('font-size', `${size}px`, 'important');
        const lh = parseFloat(o.lineHeight);
        if (Number.isFinite(lh) && lh < size * 1.25) {
          el.style.setProperty('line-height', `${Math.round(size * 1.35)}px`, 'important');
        }
        touched.add(el);
      }
    }
  }

  function isInsideOrContainsSidebar(el) {
    if (!el || !sidebarRoot) return false;
    return el === sidebarRoot || sidebarRoot.contains(el) || el.contains(sidebarRoot);
  }

  /** 定位右侧主内容区容器（与 sidebarRoot 互斥的同级主分支，如 mat-sidenav-content / main） */
  function findMainPane() {
    const w = window.innerWidth;
    const h = window.innerHeight;
    if (w < 320 || h < 200) return null;

    const probes = [
      [Math.round(w * 0.68), Math.round(h * 0.5)],
      [Math.round(w * 0.58), Math.round(h * 0.35)],
      [Math.round(w * 0.78), Math.round(h * 0.65)],
    ];
    for (const [px, py] of probes) {
      let el = document.elementFromPoint(px, py);
      let candidate = null;
      while (el && el !== document.body && el !== document.documentElement) {
        if (isInsideOrContainsSidebar(el)) break;
        const r = el.getBoundingClientRect();
        if (r.width >= w * 0.42 && r.height >= h * 0.55) {
          candidate = el;
        }
        el = el.parentElement;
      }
      if (candidate) return candidate;
    }

    const semantic = document.querySelector('mat-sidenav-content, bard-sidenav-content, main, chat-window');
    if (semantic && !isInsideOrContainsSidebar(semantic)) return semantic;
    return null;
  }

  function attachMainPane(pane) {
    if (mainRoot === pane) return;
    if (mainRoot && mainRoot.isConnected) {
      mainRoot.removeAttribute('data-gi-main');
    }
    if (mainObserver) {
      mainObserver.disconnect();
      mainObserver = null;
    }
    mainRoot = pane;
    if (!mainRoot) return;
    mainRoot.setAttribute('data-gi-main', '1');
    // 主区新增节点统一归并到根节点 rAF 批处理观察者，消除双重扫描推广按钮与全量扫描 div 的主线程抖动
  }

  /**
   * 仅对非对话子页面（库 / Gems / 已安排 / 已保存信息 / 扩展等）兜底标记主区域内容块；
   * 常规对话流已由纯 CSS 0ms 渲染前即生效，且严格排除左侧边栏与底部输入框（问问 Gemini / 免责声明）。
   * 缓存滚动容器，只在路由切换或容器断开时重新查找，避免非对话页每次 DOM 变动全量扫描 div。
   */
  function markChatZoomTargets(forceRescan = false) {
    if (!document.body) return;
    const pane = (mainRoot && mainRoot.isConnected && !isInsideOrContainsSidebar(mainRoot))
      ? mainRoot
      : findMainPane();
    if (pane) attachMainPane(pane);

    const scope = (mainRoot && mainRoot.isConnected) ? mainRoot : document.body;
    const h = window.innerHeight || 800;
    const INPUT_SEL = 'input-container, bard-input-container, input-area-v2, .input-area-container, rich-textarea, hallucination-disclaimer';

    const markBox = (el) => {
      if (!el || el.nodeType !== 1) return false;
      if (el === document.body || el === document.documentElement) return false;
      if (el.getAttribute(HOME_BTN_ATTR) === '1' || el.hasAttribute('data-gi-divider')) return false;
      if (isInsideOrContainsSidebar(el)) return false;
      if (el.matches(`header, [role="banner"], top-bar-actions, bard-mode-switcher, style, script, link, ${INPUT_SEL}`)) return false;
      if (el.closest(INPUT_SEL) || (el.querySelector && el.querySelector(INPUT_SEL))) return false;
      if (el.getAttribute('data-gi-zoom-box') === '1') return true;
      if (el.parentElement && el.parentElement.closest('[data-gi-zoom-box="1"]')) return false;
      el.setAttribute('data-gi-zoom-box', '1');
      return true;
    };

    const curPath = window.location ? window.location.pathname : '';
    const pathChanged = curPath !== lastZoomCheckedPath;
    lastZoomCheckedPath = curPath;

    // 若页面已经包含对话流（由纯 CSS 0ms 直接处理），清空非对话容器缓存并立即返回
    const hasChatView = Boolean(scope.querySelector('infinite-scroller, .conversation-container, user-query, model-response, zero-state, bard-welcome-screen'));
    if (hasChatView) {
      cachedZoomScrollContainer = null;
      return;
    }

    // 非对话子页面（库 / Gems / 已安排 / 已保存信息 / 扩展等）：优先复用已缓存容器，仅路由变动或断开时重扫
    if (mainRoot && mainRoot.isConnected) {
      if (forceRescan || pathChanged || !cachedZoomScrollContainer || !cachedZoomScrollContainer.isConnected) {
        const candidates = [...mainRoot.querySelectorAll('main, [role="main"], section, div')].filter((el) => {
          if (isInsideOrContainsSidebar(el)) return false;
          const st = getComputedStyle(el);
          const r = el.getBoundingClientRect();
          return (st.overflowY === 'auto' || st.overflowY === 'scroll') && r.height >= h * 0.45 && r.width >= 320;
        });
        cachedZoomScrollContainer = candidates[0] || mainRoot.querySelector('main, [role="main"]') || null;
      }
      if (cachedZoomScrollContainer) {
        for (const child of cachedZoomScrollContainer.children) {
          markBox(child);
        }
      }
    }
  }

  function refresh(forceFont) {
    ensureInjectedStyle();
    scheduleThemeSample();
    applyArchivedVisibility();
    throttle('icons', () => protectIconFonts(document.body), 120);
    throttle('font', () => applySidebarFont(Boolean(forceFont)), 120);
    throttle('chatzoom', markChatZoomTargets, 140);
    throttle('promo', () => {
      markDownloadAppPromos();
      ensureSidebarHomeButton();
      attachHeaderObserver();
    }, 160);
  }

  ipcRenderer.on('gemini:prefs', (_e, next) => {
    if (next && typeof next === 'object') {
      const modeChanged = next.sidebarFont !== undefined && next.sidebarFont !== prefs.sidebarFont;
      const zoomChanged = next.pageZoom !== undefined && normalizeChatZoom(next.pageZoom) !== normalizeChatZoom(prefs.pageZoom);
      if (next.sidebarWidth !== undefined) {
        customSidebarWidth = next.sidebarWidth === null ? null : clampSidebarWidth(next.sidebarWidth, window.innerWidth);
        syncSavedSidebarWidth();
      }
      if (Array.isArray(next.archivedConversations)) {
        archivedKeys = new Set(next.archivedConversations.filter((s) => typeof s === 'string' && s.trim()));
      }
      const nextHashSrc = next.archivedConversationTitleHashes || next.archivedConversationTitles;
      if (nextHashSrc && typeof nextHashSrc === 'object') {
        const nextMap = new Map();
        for (const [k, v] of Object.entries(nextHashSrc)) {
          if (typeof k === 'string' && typeof v === 'string' && k.startsWith('id:')) {
            const digest = hashArchiveTitle(v);
            if (digest) nextMap.set(k, digest);
          }
        }
        archivedTitleHashMap = nextMap;
      }
      if (next.showArchivedConversations !== undefined) {
        showArchived = Boolean(next.showArchivedConversations);
      }
      prefs = { ...prefs, ...next };
      ensureInjectedStyle();
      applyArchivedVisibility();
      if (zoomChanged) {
        markChatZoomTargets();
      }
      if (next.sidebarFont === 'custom' && touched.size) {
        restoreAllTouched();
      } else if (modeChanged) {
        refresh(true);
      }
      if (next.hideDownloadAppPromo !== undefined) {
        markDownloadAppPromos();
      }
    }
  });

  // document-start 阶段立即同步读取已保存的外观偏好，在首帧绘制前注入缩放、字体、归档状态与去「下载应用」规则
  try {
    const initialPrefs = ipcRenderer.sendSync('gemini:get-initial-prefs');
    if (initialPrefs && typeof initialPrefs === 'object') {
      prefs = { ...prefs, ...initialPrefs };
      if (Array.isArray(initialPrefs.archivedConversations)) {
        archivedKeys = new Set(initialPrefs.archivedConversations.filter((s) => typeof s === 'string' && s.trim()));
      }
      const initHashSrc = initialPrefs.archivedConversationTitleHashes || initialPrefs.archivedConversationTitles;
      if (initHashSrc && typeof initHashSrc === 'object') {
        const initMap = new Map();
        for (const [k, v] of Object.entries(initHashSrc)) {
          if (typeof k === 'string' && typeof v === 'string' && k.startsWith('id:')) {
            const digest = hashArchiveTitle(v);
            if (digest) initMap.set(k, digest);
          }
        }
        archivedTitleHashMap = initMap;
      }
      if (initialPrefs.showArchivedConversations !== undefined) {
        showArchived = Boolean(initialPrefs.showArchivedConversations);
      }
      if (initialPrefs.sidebarWidth !== undefined) {
        customSidebarWidth = initialPrefs.sidebarWidth === null
          ? null
          : clampSidebarWidth(initialPrefs.sidebarWidth, typeof window !== 'undefined' ? window.innerWidth : 1440);
      }
    }
  } catch {
    // ignore
  }

  let earlyPromoObserver = null;

  function isOverlayMenuNode(node) {
    if (!node || node.nodeType !== 1) return false;
    return Boolean(
      (node.classList && (node.classList.contains('cdk-overlay-pane') || node.classList.contains('mat-mdc-menu-panel')))
      || (node.getAttribute && (node.getAttribute('role') === 'menu' || node.getAttribute('role') === 'listbox'))
      || (node.closest && node.closest('.cdk-overlay-pane'))
      || (node.querySelector && node.querySelector('.cdk-overlay-pane, [role="menu"], [role="listbox"]')),
    );
  }

  function isSidebarConversationRowNode(node) {
    if (!node || node.nodeType !== 1) return false;
    if (node.hasAttribute && node.hasAttribute('data-gi-archived')) return true;
    if (node.matches && node.matches(ROW_CANDIDATE_SEL)) return true;
    return Boolean(node.closest && node.closest('[data-gi-archived], [data-test-id="conversation"], [class*="conversation-item"]'));
  }

  function flushPendingMutations() {
    mutationRafId = 0;
    const batch = [...pendingAddedNodes];
    pendingAddedNodes.clear();
    if (!batch.length) return;

    const sidebarBatch = [];
    let mainChanged = false;
    for (const node of batch) {
      if (!node || !node.isConnected) continue;
      const inSidebar = Boolean(sidebarRoot && sidebarRoot.isConnected && sidebarRoot.contains(node));
      if (inSidebar) {
        sidebarBatch.push(node);
        // N8：侧边栏对话行只做归档匹配，跳过昂贵的推广与图标扫描（600 条对话重绘减负）
        if (!isSidebarConversationRowNode(node)) {
          scanPromoSubtree(node);
          protectIconFonts(node);
        }
      } else {
        if (!isInsideChatContent(node)) {
          scanPromoSubtree(node);
          protectIconFonts(node);
        }
        if (mainRoot && mainRoot.isConnected && mainRoot.contains(node)) {
          mainChanged = true;
        }
      }
    }

    if (sidebarBatch.length) {
      // 仅对本帧新增的侧边栏对话行做增量归档匹配，600+ 对话场景下保持 <1ms 零卡顿
      applyArchivedVisibility(sidebarBatch);
      if (prefs.sidebarFont === 'match' || prefs.sidebarFont === 'smaller') {
        throttle('font', () => applySidebarFont(false), 260);
      }
      throttle('homebtn', ensureSidebarHomeButton, 180);
    }
    if (mainChanged) {
      markChatZoomTargets(false);
      if (window.location && isSearchRoute(window.location.pathname)) {
        applyArchivedToSearchScopes();
      }
    }
  }

  function scheduleIdleRescanAfterWake() {
    const runIdle = (fn) => {
      if (typeof window.requestIdleCallback === 'function') {
        window.requestIdleCallback(fn, { timeout: 600 });
      } else {
        setTimeout(fn, 60);
      }
    };
    // 窗口恢复可见后首帧仅做必要的轻量归档/首页对齐，把较重的全量推广与图标扫描分片到空闲回调
    requestAnimationFrame(() => {
      applyArchivedVisibility();
      ensureSidebarHomeButton();
      scheduleThemeSample();
      runIdle(() => {
        markDownloadAppPromos();
        runIdle(() => {
          protectIconFonts(document.body);
          if (prefs.sidebarFont === 'match' || prefs.sidebarFont === 'smaller') {
            applySidebarFont(false);
          }
        });
      });
    });
  }

  function isPotentialSearchNode(node) {
    if (!node || node.nodeType !== 1) return false;
    if (isOverlayMenuNode(node)) return true;
    const tag = node.tagName ? node.tagName.toLowerCase() : '';
    if (tag.includes('search') || tag.includes('dialog')) return true;
    const role = (node.getAttribute && node.getAttribute('role')) || '';
    if (role === 'dialog' || role === 'searchbox' || role === 'option' || role === 'listbox') return true;
    const cls = typeof node.className === 'string' ? node.className : '';
    if (/search|dialog|result/i.test(cls)) return true;
    return Boolean(node.closest && node.closest('.cdk-overlay-pane, [role="dialog"], mat-dialog-container, search-dialog, search-results, [class*="search-dialog" i], [class*="search-results" i]'));
  }

  function attachEarlyPromoObserver() {
    if (earlyPromoObserver || !document.documentElement) return;
    earlyPromoObserver = new MutationObserver((mutations) => {
      // N8：窗口隐藏期间 rAF 会被 Chromium 暂停，绝不把变动节点积压到 pendingAddedNodes；仅置脏标志，恢复可见后再轻量分片刷新
      if (document.hidden) {
        dirtyWhileHidden = true;
        if (pendingAddedNodes.size) pendingAddedNodes.clear();
        return;
      }
      let overlayAdded = false;
      let overlayRemoved = false;
      let searchDomTouched = false;
      for (const mut of mutations) {
        // N7：回答流式输出期间直接按 mut.target 跳过对话正文内部变动，彻底消除逐片段排队与 rAF 开销
        if (mut.target && mut.target.nodeType === 1 && isInsideChatContent(mut.target)) {
          continue;
        }
        for (const node of mut.addedNodes) {
          if (!node) continue;
          if (node.nodeType === 1) {
            pendingAddedNodes.add(node);
            if (!overlayAdded && isOverlayMenuNode(node)) {
              overlayAdded = true;
            }
            if (!searchDomTouched && archivedKeys.size && isPotentialSearchNode(node)) {
              searchDomTouched = true;
            }
          } else if (node.nodeType === 3 && mut.target && mut.target.nodeType === 1) {
            const raw = node.nodeValue;
            if (raw && raw.length <= 44 && isIconLigatureToken(raw)) {
              pendingAddedNodes.add(mut.target);
            }
          }
        }
        for (const node of mut.removedNodes) {
          if (node && node.nodeType === 1 && !overlayRemoved && isOverlayMenuNode(node)) {
            overlayRemoved = true;
          }
        }
      }
      // 菜单浮层关闭（节点移除且页面再无可见菜单）时立即清空 lastConvMenuTarget，根治跨对话误归档
      if (overlayRemoved && lastConvMenuTarget) {
        const stillOpen = document.querySelector('.cdk-overlay-pane [role="menu"], .cdk-overlay-pane .mat-mdc-menu-panel');
        if (!stillOpen) lastConvMenuTarget = null;
      }
      if (overlayAdded) {
        enhanceVisibleOverlayMenus();
        throttle('icons', () => {
          if (sidebarRoot && sidebarRoot.isConnected) protectIconFonts(sidebarRoot);
          for (const pane of document.querySelectorAll('.cdk-overlay-pane')) {
            protectIconFonts(pane);
          }
        }, 40);
      }
      // 微任务阶段在浏览器绘制前同步隐藏搜索弹窗/搜索页内的已归档对话，确保 0 帧闪现
      if (archivedKeys.size && (overlayAdded || searchDomTouched || (window.location && isSearchRoute(window.location.pathname)))) {
        applyArchivedToSearchScopes();
      }
      if (pendingAddedNodes.size && !mutationRafId) {
        mutationRafId = requestAnimationFrame(flushPendingMutations);
      }
    });
    earlyPromoObserver.observe(document.documentElement, { childList: true, subtree: true });
  }

  function applyEarlyStyle() {
    if (document.documentElement) {
      ensureInjectedStyle();
      attachEarlyPromoObserver();
      return true;
    }
    return false;
  }

  if (!applyEarlyStyle()) {
    const earlyObserver = new MutationObserver(() => {
      if (applyEarlyStyle()) earlyObserver.disconnect();
    });
    earlyObserver.observe(document, { childList: true });
  }

  function start() {
    injectPreconnectHints();
    ensureInjectedStyle();
    attachEarlyPromoObserver();
    markDownloadAppPromos();
    protectIconFonts(document.body);
    document.addEventListener('click', onDocumentClickCapture, true);
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden && dirtyWhileHidden) {
        dirtyWhileHidden = false;
        scheduleIdleRescanAfterWake();
      }
    });
    document.addEventListener('input', (e) => {
      if (!archivedKeys.size) return;
      const t = e.target;
      if (!t || t.nodeType !== 1 || isInsideChatContent(t)) return;
      if (isSearchInputElement(t)) {
        applyArchivedToSearchScopes();
        requestAnimationFrame(applyArchivedToSearchScopes);
        setTimeout(applyArchivedToSearchScopes, 160);
        setTimeout(applyArchivedToSearchScopes, 420);
      }
    }, true);
    window.addEventListener('popstate', () => {
      if (archivedKeys.size) {
        requestAnimationFrame(applyArchivedToSearchScopes);
        setTimeout(applyArchivedToSearchScopes, 180);
      }
    });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        lastConvMenuTarget = null;
      }
    }, true);

    const themeObserver = new MutationObserver(() => throttle('theme', sampleTheme, 180));
    themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['class', 'style', 'data-theme'] });
    if (document.body) {
      themeObserver.observe(document.body, { attributes: true, attributeFilter: ['class', 'style', 'data-theme'] });
    }

    window.addEventListener('resize', () => {
      syncSavedSidebarWidth();
      scheduleThemeSample();
      throttle('homebtn', ensureSidebarHomeButton, 100);
      if (showArchived && archivedKeys.size) {
        throttle('search-badge', () => {
          for (const row of document.querySelectorAll(`[${SEARCH_ARCHIVED_ATTR}="1"]`)) {
            syncSearchArchivedBadgeLayout(row);
          }
        }, 120);
      }
    }, { passive: true });
    try {
      window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => {
        setTimeout(() => refresh(false), 200);
      });
    } catch {
      // ignore
    }

    bootstrapTimer = setInterval(() => {
      bootstrapAttempts += 1;
      refresh(false);
      if ((sidebarRoot && sidebarRoot.isConnected && chromeObserver && document.querySelector(`[${MOVED_BTN_ATTR}]`)) || bootstrapAttempts >= 18) {
        clearInterval(bootstrapTimer);
        bootstrapTimer = null;
      }
    }, 350);
    setTimeout(() => refresh(false), 120);
    setTimeout(() => {
      markDownloadAppPromos();
      ensureSidebarHomeButton();
    }, 2200);
    setTimeout(() => {
      markDownloadAppPromos();
      ensureSidebarHomeButton();
    }, 5000);
  }

  if (document.readyState === 'loading') window.addEventListener('DOMContentLoaded', start, { once: true });
  else start();
}

if (typeof window !== 'undefined' && typeof document !== 'undefined' && window.location
  && window.location.hostname === 'gemini.google.com') {
  install();
}
