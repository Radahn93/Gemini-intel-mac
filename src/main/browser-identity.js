'use strict';

/**
 * 浏览器身份与 Google 登录兼容逻辑（纯函数，便于单元测试）。
 *
 * 背景（2026 年实测结论，多个 Electron 项目均已验证）：
 *   旧版本把 UA 伪装成「纯 Chrome」，但 Electron 的 client hints
 *   （navigator.userAgentData.brands / Sec-CH-UA 请求头）只有 "Chromium"，
 *   甚至在覆盖 UA 后完全不发送 —— 身份自相矛盾，Google 会走完整的
 *   GlifWebSignIn 流程并在输入邮箱后拒绝：「此浏览器或应用可能不安全」。
 *   不做任何伪装、使用 Electron 原生 UA 时，Google 反而正常放行。
 *
 * 因此默认模式为 "native"：完全不覆盖 UA。
 * 备用模式 "firefox"：仅在一个独立的登录窗口里以 Firefox 身份打开
 * accounts.google.com，并去掉 Chromium client hints，登录完成后关闭窗口。
 */

const LOGIN_MODES = Object.freeze(['native', 'firefox']);

const SIGNIN_HOSTS = new Set([
  'accounts.google.com',
  'accounts.youtube.com',
]);

const GEMINI_HOST = 'gemini.google.com';
const GEMINI_ORIGIN = `https://${GEMINI_HOST}`;

function safeUrl(value) {
  try {
    return new URL(String(value));
  } catch {
    return null;
  }
}

function hostOf(value) {
  const u = safeUrl(value);
  return u ? u.hostname.toLowerCase() : '';
}

function isSigninUrl(value) {
  const u = safeUrl(value);
  return Boolean(u && u.protocol === 'https:' && SIGNIN_HOSTS.has(u.hostname.toLowerCase()));
}

/** Google 拒绝登录时会跳到 /signin/rejected 或 /v3/signin/rejected */
function isSigninRejectedUrl(value) {
  const u = safeUrl(value);
  if (!u || u.hostname.toLowerCase() !== 'accounts.google.com') return false;
  return /\/signin\/rejected\b/i.test(u.pathname);
}

/** Google 的静默会话检查（ServiceLogin?passive=…），不弹交互式登录 */
function isPassiveSigninCheck(value) {
  const u = safeUrl(value);
  return Boolean(u && isSigninUrl(value) && u.searchParams.has('passive'));
}

function isGeminiUrl(value) {
  const u = safeUrl(value);
  return Boolean(u && u.protocol === 'https:' && u.hostname.toLowerCase() === GEMINI_HOST);
}

function isGeminiOrigin(value) {
  const u = safeUrl(value);
  return Boolean(u && u.origin === GEMINI_ORIGIN);
}

/** 允许在应用内（同一 session 的子窗口）打开的 Google 账号 / 应用页面 */
function isGoogleAuthOrAppUrl(value) {
  const u = safeUrl(value);
  if (!u || u.protocol !== 'https:') return false;
  const host = u.hostname.toLowerCase();
  if (SIGNIN_HOSTS.has(host)) return true;
  if (host === GEMINI_HOST || host === 'myaccount.google.com' || host === 'gds.google.com' || host === 'ogs.google.com') {
    return true;
  }
  return (host === 'google.com' || host.endsWith('.google.com'))
    && /ServiceLogin|signin|o\/oauth2|accounts\/SetSID/i.test(u.pathname);
}

/** 只把这些协议交给系统打开，避免 file:、smb:、自定义协议等被网页触发 */
function isSafeExternalUrl(value) {
  const u = safeUrl(value);
  return Boolean(u && ['https:', 'http:', 'mailto:'].includes(u.protocol));
}

/**
 * 估算当前 Firefox 正式版主版本号：Firefox 每 4 周发布一个大版本，
 * 128 于 2024-07-09 发布。用日期推算，避免硬编码一个很快过时的版本。
 */
function estimateFirefoxMajor(now = new Date()) {
  const base = Date.UTC(2024, 6, 9);
  const cycle = 28 * 24 * 60 * 60 * 1000;
  const elapsed = Math.floor((now.getTime() - base) / cycle);
  return Math.max(128, 128 + elapsed);
}

function buildFirefoxUserAgent(now = new Date()) {
  const v = estimateFirefoxMajor(now);
  return `Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:${v}.0) Gecko/20100101 Firefox/${v}.0`;
}

/** 去掉 Sec-CH-UA* 头（Firefox 不发送这些头，留着会与 UA 矛盾） */
function stripClientHintHeaders(headers) {
  const out = {};
  for (const [key, value] of Object.entries(headers || {})) {
    if (/^sec-ch-ua/i.test(key)) continue;
    out[key] = value;
  }
  return out;
}

function withUserAgentHeader(headers, userAgent) {
  const out = {};
  for (const [key, value] of Object.entries(headers || {})) {
    if (key.toLowerCase() === 'user-agent') continue;
    out[key] = value;
  }
  out['User-Agent'] = userAgent;
  return out;
}

function normalizeLoginMode(value) {
  return LOGIN_MODES.includes(value) ? value : 'native';
}

module.exports = {
  LOGIN_MODES,
  SIGNIN_HOSTS,
  GEMINI_ORIGIN,
  hostOf,
  isSigninUrl,
  isSigninRejectedUrl,
  isPassiveSigninCheck,
  isGeminiUrl,
  isGeminiOrigin,
  isGoogleAuthOrAppUrl,
  isSafeExternalUrl,
  estimateFirefoxMajor,
  buildFirefoxUserAgent,
  stripClientHintHeaders,
  withUserAgentHeader,
  normalizeLoginMode,
};
