'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const m = require('../src/main/gemini-preload');

test('颜色解析：rgb / rgba / 空格语法 / 透明', () => {
  assert.deepEqual(m.parseRgb('rgb(249, 248, 248)'), { r: 249, g: 248, b: 248, a: 1 });
  assert.deepEqual(m.parseRgb('rgba(0, 0, 0, 0)'), { r: 0, g: 0, b: 0, a: 0 });
  assert.deepEqual(m.parseRgb('rgb(19 19 20 / 0.5)'), { r: 19, g: 19, b: 20, a: 0.5 });
  assert.equal(m.parseRgb('transparent'), null);
  assert.equal(m.toRgbString({ r: 249.4, g: 248, b: 248 }), 'rgb(249, 248, 248)');
});

test('深浅判断：截图实测的浅色背景与 Gemini 深色背景', () => {
  assert.ok(m.luminance(m.parseRgb('rgb(249, 248, 248)')) > 0.35);
  assert.ok(m.luminance(m.parseRgb('rgb(255, 255, 255)')) > 0.35);
  assert.ok(m.luminance(m.parseRgb('rgb(19, 19, 20)')) < 0.35);
  assert.ok(m.luminance(m.parseRgb('rgb(30, 31, 32)')) < 0.35);
});

test('众数：取出现最多的颜色 / 字号', () => {
  assert.equal(m.mostCommon(['a', 'b', 'b', null, 'c']), 'b');
  assert.equal(m.mostCommon([13, 13, 11, 18]), 13);
  assert.equal(m.mostCommon([]), null);
});

test('侧边栏缩放系数：一致 / 小一号 / 关闭 / 边界', () => {
  assert.equal(m.sidebarScale('match', 16, 13).toFixed(3), (16 / 13).toFixed(3));
  assert.equal(m.sidebarScale('smaller', 16, 13).toFixed(3), (15 / 13).toFixed(3));
  assert.equal(m.sidebarScale('off', 16, 13), 1);
  assert.equal(m.sidebarScale('match', 16, 16), 1);
  assert.equal(m.sidebarScale('match', 30, 10), 1.5);
  assert.equal(m.sidebarScale('match', 0, 13), 1);
});

test('等比放大：条目对齐对话区字号，小标签按比例放大，大字不动', () => {
  const k = m.sidebarScale('match', 16, 13);
  assert.equal(m.scaledSize(13, k, 16), 16);
  assert.equal(m.scaledSize(11, k, 16), 13.5);
  assert.equal(m.scaledSize(18, k, 16), 18);
  assert.equal(m.scaledSize(16, k, 16), 16);
  assert.equal(m.scaledSize(13, 1, 16), 13);
});

test('Antigravity 分界线颜色与侧边栏去加粗 CSS 规则', () => {
  assert.equal(m.antigravityDividerColor(false), 'rgba(15, 23, 42, 0.09)');
  assert.equal(m.antigravityDividerColor(true), 'rgba(255, 255, 255, 0.09)');

  const css = m.buildSidebarUnboldCss();
  assert.match(css, /data-gi-unbold="1"/);
  assert.match(css, /data-gi-sidebar="1"/);
  assert.match(css, /font-weight:\s*400\s*!important/);
  assert.match(css, /font-variation-settings:\s*"wght"\s*400\s*!important/);
  assert.match(css, /:not\(mat-icon\)/);
  assert.match(css, /:not\(svg\)/);
});

test('「下载应用」推广按钮识别：精准命中任意图标前缀且不误伤常规下载按钮', () => {
  assert.equal(m.isDownloadAppPromo({ text: '下载应用' }), true);
  assert.equal(m.isDownloadAppPromo({ text: 'download 下载应用' }), true);
  assert.equal(m.isDownloadAppPromo({ text: 'download_2 下载应用' }), true);
  assert.equal(m.isDownloadAppPromo({ text: 'download_for_offline 下载应用' }), true);
  assert.equal(m.isDownloadAppPromo({ text: 'save_alt 下载应用' }), true);
  assert.equal(m.isDownloadAppPromo({ text: 'browser_updated 下载应用' }), true);
  assert.equal(m.isDownloadAppPromo({ cleanText: '下载应用', text: 'weird_icon 下载应用' }), true);
  assert.equal(m.isDownloadAppPromo({ text: 'get_app Get app' }), true);
  assert.equal(m.isDownloadAppPromo({ ariaLabel: 'Download desktop app' }), true);
  assert.equal(m.isDownloadAppPromo({ href: 'https://gemini.google.com/download' }), true);
  assert.equal(m.isDownloadAppPromo({ testId: 'desktop-download-app-button' }), true);

  assert.equal(m.isDownloadAppPromo({ text: '下载' }), false);
  assert.equal(m.isDownloadAppPromo({ text: '下载图片' }), false);
  assert.equal(m.isDownloadAppPromo({ text: '下载文件' }), false);
  assert.equal(m.isDownloadAppPromo({ text: 'Download CSV' }), false);
  assert.match(m.buildDownloadPromoCss(), /aria-label="下载应用"/);
  assert.match(m.buildDownloadPromoCss(), /display:\s*none\s*!important/);
});

test('Antigravity 字体与渲染 CSS：高性能无全局通配符，保护图标与公式', () => {
  const css = m.buildAntigravityFontCss();
  assert.match(css, /SF Pro Text/);
  assert.match(css, /PingFang SC/);
  assert.match(css, /SF Mono/);
  assert.match(css, /-webkit-font-smoothing:\s*antialiased\s*!important/);
  assert.match(css, /text-rendering:\s*optimizeLegibility\s*!important/);
  assert.match(css, /:not\(mat-icon\)/);
  assert.match(css, /:not\(\.katex\)/);
  assert.ok(!/body \*:not/.test(css), '不应使用低效的 body * 全页通配符扫描');
  assert.match(m.buildSidebarCustomSizeCss(), /--gi-sb-size/);
  assert.match(m.buildNativeMenuOverlayCss(), /mat-mdc-menu-panel/);
  assert.match(m.buildInjectedCss(), /data-gi-download-promo="1"/);
});

test('本地账号弹窗触发识别与资料解析', () => {
  assert.equal(m.isAccountTrigger({ ariaLabel: 'Google 账号：Alice (alice@example.com)' }), true);
  assert.equal(m.isAccountTrigger({ href: 'https://accounts.google.com/SignOutOptions?hl=zh-CN' }), true);
  assert.equal(m.isAccountTrigger({ hasAvatarImg: true, inSidebarFooter: true, text: 'Alice\nPro' }), true);
  assert.equal(m.isAccountTrigger({ text: '发起新对话' }), false);

  const prof = m.parseAccountProfile({
    ariaLabel: 'Google 账号：Alice (alice@example.com)',
    text: 'Alice\nPro',
    avatarUrl: 'https://lh3.googleusercontent.com/a/fake-avatar=s96-c',
  });
  assert.deepEqual(prof, {
    name: 'Alice',
    email: 'alice@example.com',
    plan: 'Pro',
    avatarUrl: 'https://lh3.googleusercontent.com/a/fake-avatar=s96-c',
  });
  const badAvatar = m.parseAccountProfile({ text: 'Alice', avatarUrl: 'javascript:alert(1)' });
  assert.equal(badAvatar.avatarUrl, '');
});

test('分界线缩放对齐：任意缩放下与工具栏 1px 细线 0px 错位', () => {
  for (const [w, zoom] of [[308, 1], [308, 1.1], [277, 0.9], [360, 1.25], [240, 0.75]]) {
    const g = m.alignedDividerGeometry(w, zoom);
    assert.ok(Math.abs(g.leftPx * zoom - (w - 1)) < 1e-6, `left 应精确落于 ${w - 1}`);
    assert.ok(Math.abs(g.widthPx * zoom - 1) < 1e-6, 'width 换算后应精确等于 1px');
  }
});

test('侧边栏嵌入「回到首页」按钮布局：与「搜索—关闭边栏」等距，收起时自动隐藏', () => {
  assert.equal(m.isSearchTrigger({ ariaLabel: '搜索对话内容' }), true);
  assert.equal(m.isSearchTrigger({ iconText: 'search' }), true);
  assert.equal(m.isSidebarToggleTrigger({ ariaLabel: '关闭边栏' }), true);
  assert.equal(m.isSidebarToggleTrigger({ ariaLabel: '展开边栏' }), true);
  assert.equal(m.isSidebarToggleTrigger({ ariaLabel: '主菜单' }), true);
  assert.equal(m.isSidebarToggleTrigger({ ariaLabel: 'Main menu' }), true);
  assert.equal(m.isSidebarToggleTrigger({ dataTestId: 'side-nav-menu-button' }), true);
  assert.equal(m.isSidebarToggleTrigger({ iconText: 'left_panel_close' }), true);
  assert.equal(m.isSidebarToggleTrigger({ iconText: 'left_panel_open' }), true);
  assert.equal(m.isSidebarToggleTrigger({ iconText: 'dock_to_left' }), true);
  assert.equal(m.isSidebarToggleTrigger({ ariaLabel: '关闭边栏', iconText: 'side_nav' }), true);
  assert.equal(m.isSidebarToggleTrigger({ tagName: 'BUTTON', dataTestId: 'side-nav-sparkle-button', ariaLabel: '打开边栏', iconText: 'side_nav_expand' }), true);
  assert.equal(m.isSidebarToggleTrigger({ ariaLabel: '收起侧栏' }), true);
  assert.equal(m.isSidebarToggleTrigger({ ariaLabel: '展开左侧栏' }), true);
  assert.equal(m.isSidebarToggleTrigger({ dataTestId: 'toggle-sidebar' }), true);

  // v2.4.3 真实 DOM 回归：严禁误命中折叠会话/笔记本分组（expandable-section）、Sparkle <a> 链接、disabled 打开按钮、过滤/更多/新对话按钮
  assert.equal(m.isSidebarToggleTrigger({
    tagName: 'BUTTON',
    ariaLabel: '展开/收起“全部”',
    ariaControls: 'sidenav-section-content-chats',
    iconText: 'keyboard_arrow_down',
  }), false);
  assert.equal(m.isSidebarToggleTrigger({
    tagName: 'BUTTON',
    ariaLabel: '展开/收起“笔记本”',
    ariaControls: 'sidenav-section-content-notebooks',
    inExpandableSection: true,
    iconText: 'keyboard_arrow_down',
  }), false);
  assert.equal(m.isSidebarToggleTrigger({
    tagName: 'A',
    dataTestId: 'side-nav-sparkle-button',
    href: '/',
    ariaLabel: 'Gemini – 发起新对话',
  }), false);
  assert.equal(m.isSidebarToggleTrigger({
    tagName: 'BUTTON',
    dataTestId: 'side-nav-sparkle-button',
    ariaLabel: '打开边栏',
    iconText: 'side_nav_expand',
    disabled: true,
  }), false);
  assert.equal(m.isSidebarToggleTrigger({ tagName: 'BUTTON', ariaLabel: '过滤', ariaHaspopup: 'true', iconText: 'filter_alt' }), false);
  assert.equal(m.isSidebarToggleTrigger({ tagName: 'A', href: '/app', ariaLabel: 'Gemini navigation' }), false);
  assert.equal(m.isSidebarToggleTrigger({ tagName: 'A', href: '/app', ariaLabel: '主菜单' }), false);
  assert.equal(m.isSidebarToggleTrigger({ tagName: 'BUTTON', insideLinkWithHref: true, ariaLabel: '关闭边栏' }), false);
  assert.equal(m.isSidebarToggleTrigger({ tagName: 'BUTTON', ariaLabel: '发起新对话', iconText: 'gemini_chat' }), false);
  assert.equal(m.isSidebarToggleTrigger({ tagName: 'BUTTON', ariaLabel: '开启临时对话', iconText: 'gemini_chat_temp' }), false);
  assert.equal(m.isSidebarToggleTrigger({ tagName: 'BUTTON', ariaLabel: '对话操作菜单', iconText: 'more_vert' }), false);
  assert.equal(m.isSidebarToggleTrigger({ tagName: 'BUTTON', ariaLabel: '关闭提示' }), false);
  assert.equal(m.isSidebarToggleTrigger({ tagName: 'BUTTON', ariaLabel: '展开思考过程' }), false);
  assert.equal(m.isSidebarToggleTrigger({ tagName: 'BUTTON', ariaLabel: '搜索对话内容', iconText: 'search' }), false);

  // 评分排序：展开态精准选中「关闭边栏」，折叠态精准选中「打开边栏」，绝不误碰折叠会话或 <a> Logo
  const realCloseScore = m.scoreSidebarToggleCandidate({
    info: { tagName: 'BUTTON', ariaLabel: '关闭边栏', iconText: 'side_nav' },
    inSidebar: true,
    hostVisible: true,
    wasExpanded: true,
    top: 14,
    left: 256,
  });
  const realOpenScore = m.scoreSidebarToggleCandidate({
    info: { tagName: 'BUTTON', dataTestId: 'side-nav-sparkle-button', ariaLabel: '打开边栏', iconText: 'side_nav_expand' },
    inSidebar: false,
    hostVisible: true,
    wasExpanded: false,
    top: 14,
    left: 16,
  });
  const wrongFoldChatsScore = m.scoreSidebarToggleCandidate({
    info: { tagName: 'BUTTON', ariaLabel: '展开/收起“全部”', ariaControls: 'sidenav-section-content-chats', iconText: 'keyboard_arrow_down' },
    inSidebar: true,
    hostVisible: true,
    wasExpanded: true,
    top: 260,
    left: 16,
  });
  const wrongNewChatScore = m.scoreSidebarToggleCandidate({
    info: { tagName: 'A', dataTestId: 'side-nav-sparkle-button', href: '/', ariaLabel: 'Gemini – 发起新对话' },
    inSidebar: true,
    hostVisible: true,
    wasExpanded: true,
    top: 14,
    left: 16,
  });
  assert.ok(realCloseScore >= 200);
  assert.ok(realOpenScore >= 200);
  assert.equal(wrongFoldChatsScore, -1000);
  assert.equal(wrongNewChatScore, -1000);

  const sidebarRect = { left: 0, top: 0, width: 308, height: 800 };
  const searchRect = { left: 212, top: 14, right: 248, width: 36, height: 36 };
  const toggleRect = { left: 258, top: 14, right: 294, width: 36, height: 36 };
  const layout = m.computeHomeButtonLayout(searchRect, toggleRect, sidebarRect);
  assert.ok(layout);
  assert.equal(layout.gap, 10);
  assert.equal(layout.width, 36);
  assert.equal(layout.height, 36);
  assert.equal(searchRect.left - (layout.left + layout.width), toggleRect.left - searchRect.right);
  assert.equal(layout.top, searchRect.top);

  // 点击关闭边栏后（宽度 < 160 或通过 translateX 滑出屏幕左侧）自动隐藏
  assert.equal(m.computeHomeButtonLayout(searchRect, toggleRect, { left: 0, top: 0, width: 72, height: 800 }), null);
  assert.equal(m.computeHomeButtonLayout({ left: -96, top: 14, right: -60, width: 36, height: 36 }, { left: -50, top: 14, right: -14, width: 36, height: 36 }, { left: -308, right: 0, top: 0, width: 308, height: 800 }), null);
  // 重叠 40px Material 触控区（中心距 36px）仍按中心距严格等距排布
  const overlapLayout = m.computeHomeButtonLayout(
    { left: 146.75, top: 14, right: 186.75, width: 40, height: 40 },
    { left: 182.75, top: 14, right: 222.75, width: 40, height: 40 },
    { left: 0, right: 230, top: 0, width: 230, height: 800 },
    98,
  );
  assert.ok(overlapLayout);
  assert.equal(overlapLayout.pitch, 36);
  assert.equal(overlapLayout.left + overlapLayout.width / 2, 130.75);
  assert.equal(overlapLayout.opacity, 1);

  // 拉窄侧栏接近左侧 Gemini Logo 时平滑渐隐，触碰前彻底隐藏
  const fading = m.computeHomeButtonLayout(
    { left: 132, top: 14, right: 168, width: 36, height: 36 },
    { left: 168, top: 14, right: 204, width: 36, height: 36 },
    { left: 0, right: 214, top: 0, width: 214, height: 800 },
    98,
  );
  assert.ok(fading && fading.opacity > 0 && fading.opacity < 1, '接近 Logo 时应处于渐隐过渡态');
  assert.equal(
    m.computeHomeButtonLayout(
      { left: 120, top: 14, right: 156, width: 36, height: 36 },
      { left: 156, top: 14, right: 192, width: 36, height: 36 },
      { left: 0, right: 200, top: 0, width: 200, height: 800 },
      98,
    ),
    null,
    '触碰到 Logo 前应彻底隐藏绝不重叠',
  );
  // 空间不足时会撞到左侧 Logo 也自动隐藏
  assert.equal(m.computeHomeButtonLayout({ left: 60, top: 14, right: 96, width: 36, height: 36 }, { left: 106, top: 14, right: 142, width: 36, height: 36 }, sidebarRect), null);
});

test('Trusted Types CSP 安全：首页图标使用纯 SVG DOM API，preload 中绝不使用 innerHTML', () => {
  const fs = require('fs');
  const path = require('path');
  const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'main', 'gemini-preload.js'), 'utf8');
  assert.ok(!/\.innerHTML\b|\.outerHTML\b|insertAdjacentHTML\b/.test(src), 'gemini-preload.js 禁止使用 innerHTML 以免被 Google Trusted Types CSP 拦截');

  const created = [];
  const fakeDoc = {
    createElementNS(ns, tag) {
      const node = { ns, tag, attrs: {}, children: [], setAttribute(k, v) { this.attrs[k] = v; }, appendChild(c) { this.children.push(c); } };
      created.push(node);
      return node;
    },
  };
  const svg = m.createHomeSvgElement(fakeDoc);
  assert.equal(svg.ns, 'http://www.w3.org/2000/svg');
  assert.equal(svg.tag, 'svg');
  assert.equal(svg.attrs.viewBox, '0 0 24 24');
  assert.equal(svg.children.length, 2);
});

test('侧边栏原生菜单拦截分类与生硬蓝色焦点框清理', () => {
  assert.equal(m.classifySidebarPopoverTrigger({ text: '更多', inSidebar: true }), 'more');
  assert.equal(m.classifySidebarPopoverTrigger({ text: 'more_horiz 更多', inSidebar: true }), 'more');
  assert.equal(m.classifySidebarPopoverTrigger({ ariaLabel: '设置和帮助', inSidebar: true }), 'settings');
  assert.equal(m.classifySidebarPopoverTrigger({ text: 'settings 设置', inSidebar: true }), 'settings');
  assert.equal(m.classifySidebarPopoverTrigger({ text: '自定义', inSidebar: true, hasPopup: true }), 'customize');
  assert.equal(m.classifySidebarPopoverTrigger({ text: '自定义', inSidebar: true, hasPopup: false }), null);
  assert.equal(m.classifySidebarPopoverTrigger({ text: '库', inSidebar: true, hasPopup: false }), null);
  assert.equal(m.classifySidebarPopoverTrigger({ text: '更多', inSidebar: false }), null);
  assert.equal(m.isSidebarMoreOrSettingsTrigger({ text: '更多', inSidebar: true }), true);

  const css = m.buildInjectedCss();
  assert.match(css, /mat-mdc-focus-indicator/);
  assert.match(css, /focus:not\(:focus-visible\)/);
  assert.match(css, /data-gi-home-btn="1"/);
  assert.match(css, /\[data-gi-moved-btn\]/);
  assert.ok(!/backdrop-filter/.test(css), '扁平化菜单不应包含毛玻璃 backdrop-filter');
});

test('仅对话区内容缩放：纯 CSS 零延迟生效、防嵌套叠加、严格排除侧边栏与底部输入框', () => {
  assert.equal(m.normalizeChatZoom(0.75), 0.75);
  assert.equal(m.normalizeChatZoom(0.2), 0.5);
  assert.equal(m.normalizeChatZoom(3.5), 2);
  assert.equal(m.normalizeChatZoom('bad'), 1);

  const css = m.buildChatOnlyZoomCss();
  assert.match(css, /user-query/);
  assert.match(css, /model-response/);
  assert.match(css, /\.conversation-container/);
  assert.match(css, /zoom:\s*var\(--gi-chat-zoom,\s*1\)\s*!important/);
  assert.match(css, /:not\([^)]*\[data-gi-sidebar="1"\]/);
  assert.match(css, /:not\([^)]*input-container/);
  assert.match(css, /:not\([^)]*rich-textarea/);
  assert.match(css, /:not\([^)]*hallucination-disclaimer/);
  assert.match(css, /:not\(:has\([^)]*rich-textarea/);
  assert.match(css, /zoom:\s*1\s*!important/);
});

test('Antigravity 风格侧边栏左右拖拽调节：196px–600px 上下限与窄窗保护', () => {
  assert.equal(m.SIDEBAR_WIDTH_MIN, 196);
  assert.equal(m.SIDEBAR_WIDTH_MAX, 600);
  assert.equal(m.clampSidebarWidth(100, 1440), 196);
  assert.equal(m.clampSidebarWidth(320, 1440), 320);
  assert.equal(m.clampSidebarWidth(800, 1440), 600);
  // 窄窗口（760px）自动为主对话区保留 360px 空间，上限动态收紧到 400px
  assert.equal(m.clampSidebarWidth(550, 760), 400);
  assert.equal(m.clampSidebarWidth(500, 500), 196);
  assert.equal(m.clampSidebarWidth('abc', 1440), null);

  const css = m.buildSidebarResizeCss();
  assert.match(css, /cursor:\s*col-resize/);
  assert.match(css, /data-gi-sb-resized="1"/);
  assert.match(css, /data-gi-sb-fill="1"/);
  assert.match(css, /data-gi-main-shift="margin"/);
  assert.match(css, /data-gi-dragging="1"/);
});

test('对话归档与菜单防串台/防劫持：仅 ID 匹配、多语言结构识别、SVG 无 innerHTML 与渐隐 CSS', () => {
  // B4：仅提取稳定 ID，不再退化为易碰撞的 title: 键
  assert.equal(m.extractConversationIdentity({ href: '/app/5f8a2c91e0b34d12', title: '测试' }), 'id:5f8a2c91e0b34d12');
  assert.equal(m.extractConversationIdentity({ href: '/u/0/gem/mygem/abcdef123456', title: '测试' }), 'id:abcdef123456');
  assert.equal(m.extractConversationIdentity({ jslog: '123;["c_9876543210ab"]' }), 'id:9876543210ab');
  assert.equal(m.extractConversationIdentity({ href: '/app', title: '翻译一下' }), null);
  assert.equal(m.extractConversationIdentity({}), null);

  // B1：按 Esc 关闭后（aria-expanded="false"）再点顶栏 ⋮，必须回退当前 URL 对话 ID，绝不串台到旧对话 A
  const closedBtn = { isConnected: true, hasAttribute: () => true, getAttribute: () => 'false' };
  const openBtn = { isConnected: true, hasAttribute: () => true, getAttribute: () => 'true' };
  const rClosed = m.resolveConversationMenuTarget({
    lastTarget: { primary: 'id:aaaaaaaa1111', keys: ['id:aaaaaaaa1111'], triggerEl: closedBtn, at: 1000 },
    now: 2500,
    currentPathname: '/app/bbbbbbbb2222',
  });
  assert.equal(rClosed.primaryKey, 'id:bbbbbbbb2222');
  assert.equal(rClosed.target, null);
  const rOpen = m.resolveConversationMenuTarget({
    lastTarget: { primary: 'id:aaaaaaaa1111', keys: ['id:aaaaaaaa1111'], triggerEl: openBtn, at: 1000 },
    now: 2500,
    currentPathname: '/app/bbbbbbbb2222',
  });
  assert.equal(rOpen.primaryKey, 'id:aaaaaaaa1111');
  assert.ok(rOpen.target);

  // B2：对话行内 ⋮ 即使 aria-label 叫「更多选项 / more options」或含 more_vert 图标，也绝不被「更多」浮层劫持
  assert.equal(m.classifySidebarPopoverTrigger({
    text: 'more_vert',
    cleanText: '',
    ariaLabel: '更多选项',
    iconText: 'more_vert',
    inSidebar: true,
    inConversationRow: true,
  }), null);
  assert.equal(m.classifySidebarPopoverTrigger({
    text: 'more_vert',
    cleanText: '',
    ariaLabel: 'more options',
    iconText: 'more_vert',
    inSidebar: true,
    inConversationRow: false,
  }), null);
  // 侧边栏真正带可见文字的「更多 / その他」仍正常命中
  assert.equal(m.classifySidebarPopoverTrigger({
    text: 'more_horiz 更多',
    cleanText: '更多',
    ariaLabel: '更多',
    iconText: 'more_horiz',
    inSidebar: true,
    inConversationRow: false,
  }), 'more');
  assert.equal(m.classifySidebarPopoverTrigger({
    text: 'その他',
    cleanText: 'その他',
    inSidebar: true,
  }), 'more');

  // #12：结构图标优先 + 简中 / 繁中 / 英文 / 日文全语种识别
  assert.equal(m.isConversationActionMenu(['分享对话内容', '固定', '重命名', '标记为未读', '删除']), true);
  assert.equal(m.isConversationActionMenu(['Share', 'Pin', 'Rename', 'Delete']), true);
  assert.equal(m.isConversationActionMenu(['分享對話', '重新命名', '刪除']), true);
  assert.equal(m.isConversationActionMenu(['共有', '名前を変更', '削除']), true);
  assert.equal(m.isConversationActionMenu(['未知文案1', '未知文案2'], ['edit', 'delete']), true);
  assert.equal(m.isConversationActionMenu(['全部', '准备就绪', '需要注意', '进行中']), false);

  assert.equal(m.isSidebarFilterMenu(['全部 ✓', '准备就绪', '需要注意', '进行中']), true);
  assert.equal(m.isSidebarFilterMenu(['All', 'Ready', 'Needs attention', 'In progress']), true);
  assert.equal(m.isSidebarFilterMenu(['全部', '準備就緒', '進行中']), true);
  assert.equal(m.isSidebarFilterMenu(['すべて', '準備完了', '進行中']), true);
  assert.equal(m.isSidebarFilterMenu(['X', 'Y'], ['filter_list', 'flag']), true);
  assert.equal(m.isSidebarFilterMenu(['分享对话内容', '固定', '重命名', '删除']), false);

  // #10：inspectPromoElement 不得再调用触发强制布局回流的 .innerText
  const src = require('fs').readFileSync(require('path').join(__dirname, '..', 'src', 'main', 'gemini-preload.js'), 'utf8');
  const inspectBody = src.slice(src.indexOf('function inspectPromoElement'), src.indexOf('function scanPromoSubtree'));
  assert.doesNotMatch(inspectBody, /\.innerText\b/, 'inspectPromoElement 应改用 textContent 避免强制重排');

  const fakeDoc = {
    createElementNS(ns, tag) {
      return { ns, tag, attrs: {}, children: [], setAttribute(k, v) { this.attrs[k] = v; }, appendChild(c) { this.children.push(c); } };
    },
  };
  const archSvg = m.createArchiveSvgElement(fakeDoc, false);
  const unarchSvg = m.createArchiveSvgElement(fakeDoc, true);
  assert.equal(archSvg.tag, 'svg');
  assert.equal(archSvg.children.length, 4);
  assert.equal(unarchSvg.children.length, 4);

  const css = m.buildArchiveCss();
  assert.match(css, /html:not\(\[data-gi-show-archived="1"\]\) \[data-gi-sidebar="1"\] \[data-gi-archived="1"\]/);
  assert.match(css, /display:\s*none\s*!important/);
  assert.match(css, /data-gi-archive-item="1"/);
  assert.match(css, /data-gi-archive-filter-row="1"/);
  assert.match(css, /data-gi-archive-switch="1"/);
  assert.match(css, /data-gi-archived-title="1"/);
  assert.match(css, /mask-image:\s*linear-gradient/);
  assert.match(css, /right:\s*10px\s*!important/);
  assert.doesNotMatch(css, /data-gi-archive-sep/);

  // 已归档标题右侧渐隐遮罩计算：任意侧栏宽度（含最窄 196px）下都在「已归档」角标左缘前平滑淡出
  const fadeNarrow = m.computeArchivedTitleFadeMetrics({ rowRight: 193, titleRight: 175 });
  assert.deepEqual(fadeNarrow, { fadeStart: 64, fadeEnd: 42, insetRight: 18 });
  assert.equal(175 - fadeNarrow.fadeEnd, 133); // 193 - (10 + 44 + 6) = 133，位于角标左侧 6px 处完全透明
  const fadeFlush = m.computeArchivedTitleFadeMetrics({ rowRight: 300, titleRight: 300 });
  assert.deepEqual(fadeFlush, { fadeStart: 82, fadeEnd: 60, insetRight: 0 });
  const fadeFallback = m.computeArchivedTitleFadeMetrics();
  assert.deepEqual(fadeFallback, { fadeStart: 70, fadeEnd: 48, insetRight: 12 });

  // 实测像素对齐算法：筛选菜单（16px 图标）与三点菜单（18px 图标）在 1x 与弹窗 0.98x 缩放动画帧均 0px 对齐
  const m3 = m.computeMenuAlignmentMetrics({ btnLeft: 10, sampleIconCenterX: 35.75, sampleTextLeft: 55.5, iconWidth: 18 });
  assert.ok(m3);
  assert.ok(Math.abs((10 + m3.paddingLeft + 9) - 35.75) <= 0.5);
  assert.ok(Math.abs((10 + m3.paddingLeft + 18 + m3.gap) - 55.5) <= 0.5);
  const m2 = m.computeMenuAlignmentMetrics({ btnLeft: 12, sampleIconCenterX: 31, sampleTextLeft: 51.5, iconWidth: 16 });
  assert.ok(m2);
  assert.equal(12 + m2.paddingLeft + 8, 31);
  assert.equal(12 + m2.paddingLeft + 16 + m2.gap, 51.5);
  // 弹窗 0.98x 动画帧补偿：应还原出与静止态完全一致的 CSS paddingLeft / gap
  const mAnim = m.computeMenuAlignmentMetrics({
    btnLeft: 100,
    sampleIconCenterX: 100 + 24 * 0.98,
    sampleTextLeft: 100 + 48 * 0.98,
    iconWidth: 18,
    scaleX: 0.98,
  });
  assert.deepEqual(mAnim, { paddingLeft: 15, gap: 15, iconWidth: 18 });
});

test('图标字体全面保护：杜绝搜索等 Material/Google Symbols 连字退化为 "search" 英文文本', () => {
  const agCss = m.buildAntigravityFontCss();
  const unboldCss = m.buildSidebarUnboldCss();
  const customCss = m.buildSidebarCustomSizeCss();

  // 1. 三个字体相关 CSS 规则均须排除所有图标类名、精确图标容器/icon-button 后代与运行时 data-gi-icon 标记；
  //    同时绝不使用昂贵的 [class*="..."] * 模糊子串祖先回溯，更绝不对图标子节点强制 font-family: inherit !important
  for (const css of [agCss, unboldCss, customCss]) {
    assert.match(css, /:not\(mat-icon\)/);
    assert.match(css, /:not\(svg\)/);
    assert.match(css, /mat-icon \*/, '必须排除 mat-icon 内部后代，防止嵌套图标退化为 "search"');
    assert.match(css, /bard-icon \*/);
    assert.match(css, /gds-icon \*/);
    assert.match(css, /\.google-symbols \*/);
    assert.match(css, /\[role="img"\] \*/);
    assert.match(css, /\[mat-icon-button\] \*/);
    assert.match(css, /\.mat-mdc-icon-button \*/);
    assert.match(css, /\[data-gi-icon="1"\] \*/);
    assert.doesNotMatch(css, /\[class\*=[^\]]+\]\s*\*/, '不应在 :not(...) 内使用昂贵的模糊子串后代选择器 [class*="..."] *');
    assert.match(css, /\.mat-icon/);
    assert.match(css, /\.mat-ligature-font/);
    assert.match(css, /\[class\*="google-symbols" i\]/);
    assert.match(css, /\[class\*="material-symbols" i\]/);
    assert.match(css, /\[class\*="material-icons" i\]/);
    assert.match(css, /\[class\*="gds-icon" i\]/);
    assert.match(css, /\[fonticon\]/);
    assert.match(css, /\[data-mat-icon-name\]/);
    assert.match(css, /\.mat-mdc-icon-button/);
    assert.match(css, /\[data-gi-icon="1"\]/);
  }
  assert.doesNotMatch(agCss, /font-family:\s*inherit\s*!important/, '绝不可强制 font-family: inherit !important，否则会用父级 SF Pro 覆盖 <span class="google-symbols">');

  // 2. buildAntigravityFontCss 的 button / a 规则也必须携带完整图标排除，绝不覆盖图标按钮本身
  assert.match(agCss, /:is\(p, li, [^)]*, button, a\):not\(mat-icon\):not\(svg\)/);

  // 3. 连字词法、引号剥离与 N8 回归：伪元素关键字 none / normal 绝不当作图标连字
  assert.equal(m.isIconLigatureToken('search'), true);
  assert.equal(m.isIconLigatureToken('more_vert'), true);
  assert.equal(m.isIconLigatureToken('download_2'), true);
  assert.equal(m.isIconLigatureToken('搜索'), false);
  assert.equal(m.isIconLigatureToken('New York Weather'), false);
  assert.equal(m.stripCssQuotes('"search"'), 'search');
  assert.equal(m.stripCssQuotes("'close'"), 'close');
  assert.equal(m.stripCssQuotes('none'), 'none');
  assert.equal(m.cssStringContent('"search"'), 'search');
  assert.equal(m.cssStringContent("'close'"), 'close');
  assert.equal(m.cssStringContent('none'), '', 'N8: CSS 关键字 none 不应被识别为伪元素连字');
  assert.equal(m.cssStringContent('normal'), '', 'N8: CSS 关键字 normal 不应被识别为伪元素连字');
  assert.equal(m.cssStringContent('open-quote'), '');

  // 4. 运行时自愈探测：模拟混淆类名的 "search" 图标（被我们强制字体覆盖，解除后露出 Google Symbols）
  const makeNode = (tag, text, parent = null) => {
    const attrs = {};
    return {
      nodeType: 1,
      tagName: tag.toUpperCase(),
      textContent: text,
      parentElement: parent,
      attrs,
      getAttribute(k) { return attrs[k] ?? null; },
      setAttribute(k, v) { attrs[k] = String(v); },
      removeAttribute(k) { delete attrs[k]; },
    };
  };

  // 4a. 混淆类名图标节点：临时加 data-gi-icon="1" 后暴露 Google Symbols -> 永久保留标记
  const btn = makeNode('button', 'search');
  const obfSpan = makeNode('span', 'search', btn);
  const styleForObf = (el) => {
    if (el === obfSpan) {
      return { fontFamily: el.getAttribute('data-gi-icon') === '1' ? '"Google Symbols"' : '-apple-system, "SF Pro Text"' };
    }
    return { fontFamily: '-apple-system, "SF Pro Text"' };
  };
  const hit = m.probeAndProtectIconElement(obfSpan, styleForObf);
  assert.equal(hit, obfSpan);
  assert.equal(obfSpan.getAttribute('data-gi-icon'), '1');
  assert.equal(btn.getAttribute('data-gi-icon'), null, '仅在真正的图标字体节点上保留标记');

  // 4b. 父子节点均为图标字体时，叶节点与父节点均须保留 data-gi-icon="1"（绝不剥离叶节点标记）
  const iconParent = makeNode('div', 'search');
  const iconChild = makeNode('span', 'search', iconParent);
  const styleForNestedIcon = (el) => ({
    fontFamily: el.getAttribute('data-gi-icon') === '1' ? '"Google Symbols"' : '-apple-system, "SF Pro Text"',
  });
  const nestedHit = m.probeAndProtectIconElement(iconChild, styleForNestedIcon);
  assert.equal(nestedHit, iconParent);
  assert.equal(iconParent.getAttribute('data-gi-icon'), '1');
  assert.equal(iconChild.getAttribute('data-gi-icon'), '1', '嵌套图标叶节点也必须保留 data-gi-icon="1"');

  // 4c. 伪元素 ::before 注入 "search" 图标
  const pseudoBtn = makeNode('button', '');
  const pseudoSpan = makeNode('span', '', pseudoBtn);
  const styleForPseudo = (el, pseudo) => {
    if (el === pseudoSpan && pseudo === '::before' && el.getAttribute('data-gi-icon') === '1') {
      return { fontFamily: '"Material Symbols Outlined"' };
    }
    return { fontFamily: '-apple-system, "SF Pro Text"' };
  };
  const hitPseudo = m.probeAndProtectIconElement(pseudoSpan, styleForPseudo);
  assert.equal(hitPseudo, pseudoSpan);
  assert.equal(pseudoSpan.getAttribute('data-gi-icon'), '1');

  // 4c. 常规英文对话标题（如 "readme" / "search"）：原生字体为 Google Sans -> 清除临时标记，零误伤
  const rowLink = makeNode('a', 'search');
  const titleSpan = makeNode('span', 'search', rowLink);
  const styleForNormalText = () => ({ fontFamily: '"Google Sans Text", Roboto, sans-serif' });
  const miss = m.probeAndProtectIconElement(titleSpan, styleForNormalText);
  assert.equal(miss, null);
  assert.equal(titleSpan.getAttribute('data-gi-icon'), null);
  assert.equal(rowLink.getAttribute('data-gi-icon'), null);
});

test('搜索功能归档屏蔽：默认在搜索弹窗与 /search 结果中彻底隐藏已归档对话，同名不误伤', () => {
  // 1. CSS 同时在默认态隐藏搜索结果中的已归档条目，并在打开「归档」开关后显示角标
  const css = m.buildArchiveCss();
  assert.match(css, /html:not\(\[data-gi-show-archived="1"\]\) \[data-gi-search-archived="1"\]/);
  assert.match(css, /html\[data-gi-show-archived="1"\] \[data-gi-search-archived="1"\]::after/);

  // 2. 搜索页路由识别与标题归一化
  assert.equal(m.isSearchRoute('/search'), true);
  assert.equal(m.isSearchRoute('/u/0/search'), true);
  assert.equal(m.isSearchRoute('/u/1/search/query'), true);
  assert.equal(m.isSearchRoute('/app/5f8a2c91e0b34d12'), false);
  assert.equal(m.normalizeArchiveTitle('  项目架构设计评审… '), '项目架构设计评审');
  assert.equal(m.normalizeArchiveTitle('New   York Weather...'), 'new york weather');

  // 3. 搜索结果属性 ID 匹配（href / jslog / 原始 ID 子串）
  const archivedKeys = new Set(['id:5f8a2c91e0b34d12', 'id:abcdef987654']);
  const byHref = m.matchArchivedIdInStrings(['/u/0/app/5f8a2c91e0b34d12?hl=zh-CN'], archivedKeys);
  assert.deepEqual(byHref, { hasExplicitId: true, idKey: 'id:5f8a2c91e0b34d12', matched: true });
  const byJslog = m.matchArchivedIdInStrings(['12345; track:click; metadata:["c_abcdef987654"]'], archivedKeys);
  assert.deepEqual(byJslog, { hasExplicitId: true, idKey: 'id:abcdef987654', matched: true });
  const byRawAttr = m.matchArchivedIdInStrings(['conv-item-5f8a2c91e0b34d12'], archivedKeys);
  assert.deepEqual(byRawAttr, { hasExplicitId: true, idKey: 'id:5f8a2c91e0b34d12', matched: true });
  const unarchivedHref = m.matchArchivedIdInStrings(['/app/999999999999'], archivedKeys);
  assert.deepEqual(unarchivedHref, { hasExplicitId: true, idKey: 'id:999999999999', matched: false });

  // 4. 判定优先级：有明确 ID 时严格按 ID 判定，同名未归档对话绝不误藏
  assert.equal(m.shouldArchiveSearchResult({
    idKey: 'id:999999999999',
    hasExplicitId: true,
    candidateTitles: ['项目架构设计评审'],
    archivedKeys,
    archivedTitles: ['项目架构设计评审'],
    activeTitles: [],
  }), false);
  assert.equal(m.shouldArchiveSearchResult({
    idKey: 'id:5f8a2c91e0b34d12',
    hasExplicitId: true,
    archivedKeys,
  }), true);

  // 5. 无 DOM ID（纯 Angular 点击事件行）时，通过无歧义标题精确匹配隐藏已归档对话，同名冲突时宁可不误藏
  assert.equal(m.shouldArchiveSearchResult({
    hasExplicitId: false,
    candidateTitles: ['项目架构设计评审', '2026年12月10日'],
    archivedKeys,
    archivedTitles: ['项目架构设计评审'],
    activeTitles: ['周末徒步路线规划'],
  }), true);
  assert.equal(m.shouldArchiveSearchResult({
    hasExplicitId: false,
    candidateTitles: ['你好'],
    archivedKeys,
    archivedTitles: ['你好'],
    activeTitles: ['你好'],
  }), false);

  // 6. 搜索栏「已归档」角标自动避让右侧日期（今天 / 2天 垂直对齐成列，长日期自动左移，无日期贴右）
  assert.match(css, /right:\s*var\(--gi-search-badge-right,\s*62px\)\s*!important/);
  assert.match(css, /top:\s*var\(--gi-search-badge-top,\s*50%\)\s*!important/);
  assert.match(css, /data-gi-search-archived-title="1"/);

  const rowRect = { left: 0, right: 700, top: 100, bottom: 148, width: 700, height: 48 };
  const todayBadge = m.computeSearchArchiveBadgeMetrics({
    rowRect,
    dateRect: { left: 652, right: 680, top: 115, height: 18, width: 28 },
  });
  assert.deepEqual(todayBadge, { rightPx: 58, topPx: 24 });

  const twoDaysBadge = m.computeSearchArchiveBadgeMetrics({
    rowRect,
    dateRect: { left: 658, right: 680, top: 115, height: 18, width: 22 },
  });
  assert.deepEqual(twoDaysBadge, { rightPx: 58, topPx: 24 }); // 与「今天」对齐同一竖列

  const longDateBadge = m.computeSearchArchiveBadgeMetrics({
    rowRect,
    dateRect: { left: 590, right: 680, top: 115, height: 18, width: 90 },
  });
  assert.deepEqual(longDateBadge, { rightPx: 120, topPx: 24 }); // 距长日期左侧留足 10px 绝不重叠

  const noDateBadge = m.computeSearchArchiveBadgeMetrics({ rowRect, dateRect: null });
  assert.deepEqual(noDateBadge, { rightPx: 14, topPx: null });

  // 7. 标题不可逆哈希一致性（与 config.js 完全一致，不落盘明文）+ N1/N6/N7/N8 源码静态回归门禁
  const { hashArchiveTitle: cfgHash } = require('../src/main/config');
  const h1 = m.hashArchiveTitle('  项目架构设计评审… ');
  assert.match(h1, /^h:[0-9a-f]{32}$/);
  assert.equal(h1, cfgHash('项目架构设计评审'));
  assert.equal(m.shouldArchiveSearchResult({
    hasExplicitId: false,
    candidateTitles: ['项目架构设计评审'],
    archivedKeys,
    archivedTitleHashes: [h1],
    activeTitleHashes: [],
  }), true);
  const src = require('fs').readFileSync(require('path').join(__dirname, '..', 'src', 'main', 'gemini-preload.js'), 'utf8');
  assert.match(src, /cssStringContent\(getComputedStyle\(el, '::before'\)\.content\)/, 'N8: protectIconFonts 必须使用 cssStringContent 过滤 none');
  assert.match(src, /!isIconLigatureToken\(el\.textContent\)/, 'v2.3.2: 含空 ripple 子节点的图标文本元素不可被 childElementCount 误跳过');
  assert.match(src, /node\.nodeType === 3 && mut\.target/, 'v2.3.2: 须监听新增图标连字文本节点并纳入保护队列');
  assert.match(src, /if \(document\.hidden\)/, 'N8: 隐藏期间不应积压 pendingAddedNodes');
  assert.match(src, /isInsideChatContent\(mut\.target\)/, 'N7: 流式输出期间应按 mut.target 直接跳过对话正文变动');
  assert.match(src, /\.sidenav-header-buttons \.close-sidenav-button button/, 'v2.4.3: 展开态必须精确绑定官方 close-sidenav-button');
  assert.match(src, /side-nav-sparkle-button button\[data-test-id="side-nav-sparkle-button"\]/, 'v2.4.3: 折叠态必须精确绑定官方 side-nav-sparkle-button <button>');
  assert.match(src, /expandable-section/, 'v2.4.3: 必须硬拦截 expandable-section 绝不误触折叠会话');
  assert.match(src, /desktop-get-app-button/, 'v2.4.3: 0ms CSS 隐藏官方 desktop-get-app-button');
  assert.match(src, /\[data-gi-sidebar="1"\]:not\(\.collapsed\)/, 'v2.4.3: 自定义侧栏宽度规则绝不覆盖折叠态 .collapsed');
  assert.match(src, /gemini:route-changed/, 'v2.4.3: SPA 切换对话时须同步刷新侧栏开关标记');
  const mainSrc = require('fs').readFileSync(require('path').join(__dirname, '..', 'src', 'main', 'main.js'), 'utf8');
  assert.match(mainSrc, /gemini:route-changed/, 'v2.4.3: main.js did-navigate-in-page 须通知 preload 同步侧栏开关');
});
