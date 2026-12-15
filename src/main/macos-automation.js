'use strict';

const { execFile } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

/* ------------------------------------------------------------------ *
 * 键码表（macOS 虚拟键码，按物理位置，Intel / Apple Silicon 通用）
 * ------------------------------------------------------------------ */
const KEYCODES = Object.freeze({
  a: 0, s: 1, d: 2, f: 3, h: 4, g: 5, z: 6, x: 7, c: 8, v: 9,
  b: 11, q: 12, w: 13, e: 14, r: 15, y: 16, t: 17,
  1: 18, 2: 19, 3: 20, 4: 21, 6: 22, 5: 23,
  '=': 24, 9: 25, 7: 26, '-': 27, 8: 28, 0: 29,
  ']': 30, o: 31, u: 32, '[': 33, i: 34, p: 35,
  return: 36, l: 37, j: 38, "'": 39, k: 40, ';': 41, '\\': 42, ',': 43, '/': 44, n: 45, m: 46, '.': 47,
  tab: 48, space: 49, '`': 50, backspace: 51, escape: 53,
  capslock: 57, keypadenter: 76,
  help: 114, home: 115, pageup: 116, forwarddelete: 117, end: 119, pagedown: 121,
  left: 123, right: 124, down: 125, up: 126,
  f1: 122, f2: 120, f3: 99, f4: 118, f5: 96, f6: 97, f7: 98, f8: 100, f9: 101, f10: 109,
  f11: 103, f12: 111, f13: 105, f14: 107, f15: 113, f16: 106, f17: 64, f18: 79, f19: 80, f20: 90,
});

const MODIFIERS = Object.freeze({
  command: Object.freeze({ name: 'command', code: 55, flag: 0x100000 }),
  shift: Object.freeze({ name: 'shift', code: 56, flag: 0x20000 }),
  option: Object.freeze({ name: 'option', code: 58, flag: 0x80000 }),
  control: Object.freeze({ name: 'control', code: 59, flag: 0x40000 }),
  fn: Object.freeze({ name: 'fn', code: 63, flag: 0x800000 }),
});

/** 兼容 Playwright / xdotool / 口语化的键名（已去掉空格和下划线、转小写） */
const KEY_ALIASES = Object.freeze({
  meta: 'command', cmd: 'command', super: 'command', win: 'command', windows: 'command', os: 'command',
  commandorcontrol: 'command', cmdorctrl: 'command', '⌘': 'command',
  ctrl: 'control', '⌃': 'control',
  alt: 'option', opt: 'option', altgr: 'option', '⌥': 'option',
  '⇧': 'shift', function: 'fn', globe: 'fn',
  enter: 'return', '↵': 'return', '⏎': 'return', kpenter: 'keypadenter', numpadenter: 'keypadenter',
  esc: 'escape',
  // 与 Playwright / xdotool 一致：Delete = 向前删除，Backspace = 退格
  delete: 'forwarddelete', del: 'forwarddelete',
  bksp: 'backspace', bs: 'backspace',
  arrowleft: 'left', arrowright: 'right', arrowup: 'up', arrowdown: 'down',
  pgup: 'pageup', pgdn: 'pagedown', pgdown: 'pagedown',
  insert: 'help', ins: 'help', caps: 'capslock',
  spacebar: 'space',
  minus: '-', hyphen: '-', dash: '-', equal: '=', equals: '=', comma: ',', period: '.', dot: '.', fullstop: '.',
  slash: '/', forwardslash: '/', backslash: '\\', semicolon: ';', quote: "'", apostrophe: "'", singlequote: "'",
  backquote: '`', grave: '`', backtick: '`',
  bracketleft: '[', leftbracket: '[', bracketright: ']', rightbracket: ']',
  plus: '+', underscore: '_', asterisk: '*', star: '*', question: '?', questionmark: '?', colon: ':',
});

/** 需要 Shift 才能打出的字符 → 基础键 */
const SHIFTED_CHARS = Object.freeze({
  '!': '1', '@': '2', '#': '3', $: '4', '%': '5', '^': '6', '&': '7', '*': '8', '(': '9', ')': '0',
  _: '-', '+': '=', '{': '[', '}': ']', '|': '\\', ':': ';', '"': "'", '<': ',', '>': '.', '?': '/', '~': '`',
});

/* CoreGraphics 常量（直接用数值，不依赖 JXA 桥接是否导出具名常量） */
const CG = Object.freeze({
  LEFT_DOWN: 1, LEFT_UP: 2, RIGHT_DOWN: 3, RIGHT_UP: 4, MOVED: 5,
  LEFT_DRAGGED: 6, RIGHT_DRAGGED: 7, OTHER_DOWN: 25, OTHER_UP: 26, OTHER_DRAGGED: 27,
  BUTTON_LEFT: 0, BUTTON_RIGHT: 1, BUTTON_CENTER: 2,
});

const BUTTONS = Object.freeze({
  left: { button: CG.BUTTON_LEFT, down: CG.LEFT_DOWN, up: CG.LEFT_UP, drag: CG.LEFT_DRAGGED },
  right: { button: CG.BUTTON_RIGHT, down: CG.RIGHT_DOWN, up: CG.RIGHT_UP, drag: CG.RIGHT_DRAGGED },
  middle: { button: CG.BUTTON_CENTER, down: CG.OTHER_DOWN, up: CG.OTHER_UP, drag: CG.OTHER_DRAGGED },
});

/* ------------------------------------------------------------------ *
 * 键名解析
 * ------------------------------------------------------------------ */
function resolveKeyToken(raw) {
  if (raw === undefined || raw === null) return null;
  const original = String(raw);
  if (original === ' ') return { type: 'key', code: KEYCODES.space, flags: 0 };
  const trimmed = original.trim();
  if (!trimmed) return null;

  // 注意：大写字母按普通字母处理（官方示例用 "Meta+A" 表示全选，而不是 ⌘⇧A）；
  // 需要输入大写文本时模型会用 type 动作。只有 ! @ # + 这类符号才隐含 Shift。
  if (trimmed.length === 1) {
    if (Object.prototype.hasOwnProperty.call(SHIFTED_CHARS, trimmed)) {
      return { type: 'key', code: KEYCODES[SHIFTED_CHARS[trimmed]], flags: MODIFIERS.shift.flag };
    }
  }

  let norm = trimmed.toLowerCase().replace(/[\s_]+/g, '');
  // Playwright 风格：KeyA / Digit1 / Numpad1 / ShiftLeft / MetaRight
  let m = /^key([a-z])$/.exec(norm);
  if (m) norm = m[1];
  m = /^(?:digit|numpad)([0-9])$/.exec(norm);
  if (m) norm = m[1];
  m = /^(control|ctrl|shift|meta|alt|option|command|cmd)(left|right)$/.exec(norm);
  if (m) norm = m[1];

  if (Object.prototype.hasOwnProperty.call(KEY_ALIASES, norm)) norm = KEY_ALIASES[norm];
  if (Object.prototype.hasOwnProperty.call(MODIFIERS, norm)) {
    const mod = MODIFIERS[norm];
    return { type: 'modifier', name: mod.name, code: mod.code, flag: mod.flag };
  }
  if (norm.length === 1 && Object.prototype.hasOwnProperty.call(SHIFTED_CHARS, norm)) {
    return { type: 'key', code: KEYCODES[SHIFTED_CHARS[norm]], flags: MODIFIERS.shift.flag };
  }
  if (Object.prototype.hasOwnProperty.call(KEYCODES, norm)) {
    return { type: 'key', code: KEYCODES[norm], flags: 0 };
  }
  return null;
}

function splitCombo(input) {
  if (Array.isArray(input)) {
    return input.flatMap((item) => (typeof item === 'string' && item.length > 1 && item.includes('+') ? splitCombo(item) : [item]));
  }
  const s = String(input ?? '');
  if (s === '+') return ['+'];
  if (s.endsWith('++')) return [...s.slice(0, -2).split('+'), '+'];
  if (s.length > 1 && s.includes('+')) return s.split('+');
  return [s];
}

/**
 * 解析 "Meta+Shift+A" / ["Command","Space"] 这类组合键。
 * @returns {{ modifiers: Array<{name:string,code:number,flag:number}>, flags: number, keyCode: number|null, unknown: string[] }}
 */
function parseKeyCombo(input) {
  const modifiers = [];
  let flags = 0;
  let key = null;
  const unknown = [];
  for (const token of splitCombo(input)) {
    if (token === '' || token === undefined || token === null) continue;
    const r = resolveKeyToken(token);
    if (!r) {
      unknown.push(String(token));
    } else if (r.type === 'modifier') {
      if (!(flags & r.flag)) {
        modifiers.push(MODIFIERS[r.name]);
        flags |= r.flag;
      }
    } else {
      key = r;
    }
  }
  if (key && key.flags & MODIFIERS.shift.flag && !(flags & MODIFIERS.shift.flag)) {
    modifiers.push(MODIFIERS.shift);
    flags |= MODIFIERS.shift.flag;
  }
  return { modifiers, flags, keyCode: key ? key.code : null, unknown };
}

/* ------------------------------------------------------------------ *
 * 事件序列 → JXA 脚本（只插入数字，杜绝脚本注入）
 * ------------------------------------------------------------------ */
const JXA_PRELUDE = [
  "ObjC.import('CoreGraphics');",
  'function P(ev){ if(!ev){ throw new Error("CGEvent 创建失败"); } $.CGEventPost(0, ev); }',
  'function M(t,x,y,b,cs,f){ var ev=$.CGEventCreateMouseEvent(null,t,$.CGPointMake(x,y),b); if(cs>0){ $.CGEventSetIntegerValueField(ev,1,cs); } if(f){ $.CGEventSetFlags(ev,f); } P(ev); }',
  'function K(c,d,f){ var ev=$.CGEventCreateKeyboardEvent(null,c,d); $.CGEventSetFlags(ev,f); P(ev); }',
  'function S(dy,dx,f){ var ev; if (typeof $.CGEventCreateScrollWheelEvent2 === "function") { ev=$.CGEventCreateScrollWheelEvent2(null,0,2,dy,dx,0); } else { ev=$.CGEventCreateScrollWheelEvent(null,0,2,dy,dx); } if(ev && f){ $.CGEventSetFlags(ev,f); } P(ev); }',
].join('\n');

function int(v) {
  const n = Math.trunc(Number(v));
  return Number.isFinite(n) ? String(n) : '0';
}

function num(v) {
  const n = Number(v);
  return Number.isFinite(n) ? String(Math.round(n * 1000) / 1000) : '0';
}

function opsToJxa(ops) {
  const lines = [JXA_PRELUDE];
  for (const op of ops) {
    if (op.t === 'mouse') {
      lines.push(`M(${int(op.type)},${num(op.x)},${num(op.y)},${int(op.button)},${int(op.clickState || 0)},${int(op.flags || 0)});`);
    } else if (op.t === 'key') {
      lines.push(`K(${int(op.code)},${op.down ? 'true' : 'false'},${int(op.flags || 0)});`);
    } else if (op.t === 'scroll') {
      lines.push(`S(${int(op.dy)},${int(op.dx)},${int(op.flags || 0)});`);
    } else if (op.t === 'delay') {
      lines.push(`delay(${num(op.s)});`);
    } else {
      throw new Error(`未知事件类型：${op.t}`);
    }
  }
  return lines.join('\n');
}

/* 事件序列构造器（纯函数，可单测） */
function clickOps({ x, y, button = 'left', clicks = 1, flags = 0 }) {
  const b = BUTTONS[button] || BUTTONS.left;
  const ops = [{ t: 'mouse', type: CG.MOVED, x, y, button: CG.BUTTON_LEFT, flags }, { t: 'delay', s: 0.04 }];
  for (let c = 1; c <= clicks; c += 1) {
    ops.push({ t: 'mouse', type: b.down, x, y, button: b.button, clickState: c, flags });
    ops.push({ t: 'delay', s: 0.025 });
    ops.push({ t: 'mouse', type: b.up, x, y, button: b.button, clickState: c, flags });
    if (c < clicks) ops.push({ t: 'delay', s: 0.06 });
  }
  return ops;
}

function dragOps({ from, to, flags = 0, steps = 16 }) {
  const ops = [
    { t: 'mouse', type: CG.MOVED, x: from.x, y: from.y, button: CG.BUTTON_LEFT, flags },
    { t: 'delay', s: 0.04 },
    { t: 'mouse', type: CG.LEFT_DOWN, x: from.x, y: from.y, button: CG.BUTTON_LEFT, clickState: 1, flags },
    { t: 'delay', s: 0.08 },
  ];
  for (let i = 1; i <= steps; i += 1) {
    const x = from.x + ((to.x - from.x) * i) / steps;
    const y = from.y + ((to.y - from.y) * i) / steps;
    ops.push({ t: 'mouse', type: CG.LEFT_DRAGGED, x, y, button: CG.BUTTON_LEFT, flags });
    ops.push({ t: 'delay', s: 0.015 });
  }
  ops.push({ t: 'delay', s: 0.05 });
  ops.push({ t: 'mouse', type: CG.LEFT_UP, x: to.x, y: to.y, button: CG.BUTTON_LEFT, clickState: 1, flags });
  return ops;
}

function scrollOps({ x, y, direction, pixels, flags = 0, chunks = 6 }) {
  const mag = Math.max(10, Math.min(3000, Math.round(Number(pixels) || 300)));
  const dir = String(direction || 'down').toLowerCase();
  let dy = 0;
  let dx = 0;
  if (dir === 'up') dy = mag;
  else if (dir === 'down') dy = -mag;
  else if (dir === 'left') dx = mag;
  else if (dir === 'right') dx = -mag;
  else throw new Error(`不支持的滚动方向：${direction}`);
  const ops = [{ t: 'mouse', type: CG.MOVED, x, y, button: CG.BUTTON_LEFT, flags }, { t: 'delay', s: 0.04 }];
  let remY = dy;
  let remX = dx;
  for (let i = chunks; i >= 1; i -= 1) {
    const stepY = Math.round(remY / i);
    const stepX = Math.round(remX / i);
    remY -= stepY;
    remX -= stepX;
    ops.push({ t: 'scroll', dy: stepY, dx: stepX, flags });
    ops.push({ t: 'delay', s: 0.02 });
  }
  return { ops, dy, dx };
}

/** mode: 'press' | 'down' | 'up'；baseFlags 是当前已按住（key_down）的修饰键 */
function keyComboOps(combo, mode = 'press', baseFlags = 0) {
  const ops = [];
  let flags = baseFlags;
  const newMods = combo.modifiers.filter((m) => !(baseFlags & m.flag));
  if (mode === 'press' || mode === 'down') {
    for (const mod of newMods) {
      flags |= mod.flag;
      ops.push({ t: 'key', code: mod.code, down: true, flags });
    }
    if (combo.keyCode !== null) {
      ops.push({ t: 'key', code: combo.keyCode, down: true, flags });
    }
  }
  if (mode === 'press') {
    ops.push({ t: 'delay', s: 0.03 });
  }
  if (mode === 'up') {
    flags = baseFlags;
  }
  if (mode === 'press' || mode === 'up') {
    if (combo.keyCode !== null) {
      ops.push({ t: 'key', code: combo.keyCode, down: false, flags });
    }
    const releaseMods = mode === 'up' ? combo.modifiers.filter((m) => baseFlags & m.flag) : newMods;
    for (const mod of [...releaseMods].reverse()) {
      flags &= ~mod.flag;
      ops.push({ t: 'key', code: mod.code, down: false, flags });
    }
  }
  return { ops, flags };
}

/* ------------------------------------------------------------------ */

function denormalizeCoord(value, size) {
  const n = Number(value);
  if (!Number.isFinite(n) || !(size > 0)) return 0;
  const clamped = Math.max(0, Math.min(1000, n));
  return Math.max(0, Math.min(size - 1, Math.round((clamped / 1000) * size)));
}

function hasCoord(args, kx = 'x', ky = 'y') {
  return args && args[kx] !== undefined && args[kx] !== null && args[ky] !== undefined && args[ky] !== null;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function execFileAsync(cmd, args, options = {}) {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { timeout: 30000, ...options }, (error, stdout, stderr) => {
      if (error) {
        const msg = String(stderr || stdout || error.message || '').trim();
        const err = new Error(msg || `${cmd} 执行失败（code ${error.code}）`);
        err.code = error.code;
        reject(err);
        return;
      }
      resolve({ stdout: String(stdout || ''), stderr: String(stderr || '') });
    });
  });
}

function runJxa(script) {
  if (process.platform !== 'darwin') {
    return Promise.reject(new Error('桌面自动化仅支持 macOS。'));
  }
  return execFileAsync('/usr/bin/osascript', ['-l', 'JavaScript', '-e', script], { timeout: 20000 });
}

class MacOSAutomation {
  constructor({ screen, nativeImage, clipboard, runScript = runJxa, exec = execFileAsync, platform = process.platform }) {
    this.screen = screen;
    this.nativeImage = nativeImage;
    this.clipboard = clipboard;
    this.runScript = runScript;
    this.exec = exec;
    this.platform = platform;
    this.heldFlags = 0;
    this.heldModifiers = [];
    this.heldButton = null;
    this.lastCapture = null;
  }

  getDisplay() {
    const d = this.screen.getPrimaryDisplay();
    const bounds = d.bounds || { x: 0, y: 0, width: d.size.width, height: d.size.height };
    return {
      x: bounds.x || 0,
      y: bounds.y || 0,
      width: d.size.width,
      height: d.size.height,
      scaleFactor: d.scaleFactor || 1,
    };
  }

  /** 兼容旧接口 */
  getScreenSize() {
    const { width, height, scaleFactor } = this.getDisplay();
    return { width, height, scaleFactor };
  }

  toScreenPoint(nx, ny) {
    const d = this.getDisplay();
    return { x: d.x + denormalizeCoord(nx, d.width), y: d.y + denormalizeCoord(ny, d.height) };
  }

  cursorPoint() {
    try {
      const p = this.screen.getCursorScreenPoint();
      return { x: Math.round(p.x), y: Math.round(p.y) };
    } catch {
      const d = this.getDisplay();
      return { x: d.x + Math.round(d.width / 2), y: d.y + Math.round(d.height / 2) };
    }
  }

  pointFromArgs(args, kx = 'x', ky = 'y') {
    return hasCoord(args, kx, ky) ? this.toScreenPoint(args[kx], args[ky]) : this.cursorPoint();
  }

  run(ops) {
    return this.runScript(opsToJxa(ops));
  }

  async captureScreenPngBase64() {
    if (this.platform !== 'darwin') {
      throw new Error('截屏仅支持 macOS。');
    }
    const tmpFile = path.join(os.tmpdir(), `gemini-intel-cu-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}.png`);
    try {
      // -x 静音；-m 只截主显示器（与坐标换算所用的主显示器一致）
      await this.exec('/usr/sbin/screencapture', ['-x', '-m', '-t', 'png', tmpFile], { timeout: 15000 });
      if (!fs.existsSync(tmpFile) || fs.statSync(tmpFile).size === 0) {
        throw new Error('截屏没有产生图片：请在「系统设置 → 隐私与安全性 → 屏幕录制」中授权「Gemini」后重启应用。');
      }
      const { width, height } = this.getDisplay();
      let img = this.nativeImage.createFromPath(tmpFile);
      if (img.isEmpty()) {
        throw new Error('截屏图片为空：请检查「屏幕录制」权限。');
      }
      // 缩放到逻辑分辨率（宽度上限 1440），模型返回的归一化坐标再换算回逻辑点
      const targetWidth = Math.min(width, 1440);
      const targetHeight = Math.round((height / width) * targetWidth);
      if (img.getSize().width > targetWidth) {
        img = img.resize({ width: targetWidth, height: targetHeight, quality: 'good' });
      }
      const size = img.getSize();
      this.lastCapture = { logicalWidth: width, logicalHeight: height, imageWidth: size.width, imageHeight: size.height };
      return {
        base64: img.toPNG().toString('base64'),
        mimeType: 'image/png',
        ...this.lastCapture,
      };
    } finally {
      fs.rmSync(tmpFile, { force: true });
    }
  }

  /**
   * 交互式区域截图：截到临时文件（Esc 取消时不会生成文件），成功后写入剪贴板。
   * 比「对比剪贴板前后内容」可靠，也不会把同一张图误判为取消。
   */
  async captureInteractiveRegionToClipboard() {
    if (this.platform !== 'darwin') {
      throw new Error('区域截图仅支持 macOS。');
    }
    const tmpFile = path.join(os.tmpdir(), `gemini-intel-region-${process.pid}-${Date.now()}.png`);
    try {
      try {
        await this.exec('/usr/sbin/screencapture', ['-i', '-x', '-t', 'png', tmpFile], { timeout: 180000 });
      } catch (err) {
        if (!fs.existsSync(tmpFile)) return { captured: false, cancelled: true, reason: err.message };
      }
      if (!fs.existsSync(tmpFile) || fs.statSync(tmpFile).size === 0) {
        return { captured: false, cancelled: true };
      }
      const img = this.nativeImage.createFromPath(tmpFile);
      if (img.isEmpty()) {
        return { captured: false, cancelled: true };
      }
      this.clipboard.writeImage(img);
      return { captured: true, cancelled: false };
    } finally {
      fs.rmSync(tmpFile, { force: true });
    }
  }

  snapshotClipboard() {
    const cb = this.clipboard;
    const formats = typeof cb.availableFormats === 'function' ? cb.availableFormats() : [];
    const image = cb.readImage();
    return {
      empty: formats.length === 0,
      text: cb.readText(),
      html: typeof cb.readHTML === 'function' ? cb.readHTML() : '',
      rtf: typeof cb.readRTF === 'function' ? cb.readRTF() : '',
      image: image && !image.isEmpty() ? image : null,
    };
  }

  restoreClipboard(snap) {
    const cb = this.clipboard;
    if (!snap || snap.empty) {
      cb.clear();
      return;
    }
    const data = {};
    if (snap.text) data.text = snap.text;
    if (snap.html) data.html = snap.html;
    if (snap.rtf) data.rtf = snap.rtf;
    if (snap.image) data.image = snap.image;
    if (Object.keys(data).length) cb.write(data);
    else cb.clear();
  }

  async pressCombo(input, mode = 'press') {
    const combo = parseKeyCombo(input);
    if (combo.unknown.length) {
      throw new Error(`无法识别的按键：${combo.unknown.join(', ')}`);
    }
    if (combo.keyCode === null && combo.modifiers.length === 0) {
      throw new Error(`没有可执行的按键：${JSON.stringify(input)}`);
    }
    const { ops } = keyComboOps(combo, mode, this.heldFlags);
    if (ops.length) await this.run(ops);

    // 记录 key_down / key_up 的修饰键状态，后续鼠标/键盘事件会带上这些 flags
    if (mode === 'down') {
      for (const mod of combo.modifiers) {
        if (!(this.heldFlags & mod.flag)) {
          this.heldFlags |= mod.flag;
          this.heldModifiers.push(mod);
        }
      }
    } else if (mode === 'up') {
      for (const mod of combo.modifiers) {
        this.heldFlags &= ~mod.flag;
        this.heldModifiers = this.heldModifiers.filter((m) => m.flag !== mod.flag);
      }
    }
    return combo;
  }

  async typeText(text, pressEnter) {
    if (text) {
      // 剪贴板粘贴：中文 / Emoji / 输入法状态下都可靠；完成后恢复用户原剪贴板
      const snap = this.snapshotClipboard();
      try {
        this.clipboard.writeText(text);
        await sleep(60);
        await this.run(keyComboOps(parseKeyCombo(['command', 'v']), 'press', this.heldFlags).ops);
        // 目标应用读取剪贴板是异步的，等久一点再恢复，避免粘贴成旧内容
        await sleep(350);
      } finally {
        this.restoreClipboard(snap);
      }
    }
    if (pressEnter) {
      await this.run(keyComboOps(parseKeyCombo('return'), 'press', this.heldFlags).ops);
      await sleep(120);
    }
  }

  /** 任务结束 / 中止时松开所有按住的键和鼠标，防止「Shift 卡住」 */
  async releaseAll() {
    const ops = [];
    if (this.heldButton) {
      const b = BUTTONS[this.heldButton] || BUTTONS.left;
      const p = this.cursorPoint();
      ops.push({ t: 'mouse', type: b.up, x: p.x, y: p.y, button: b.button, clickState: 1, flags: this.heldFlags });
    }
    let flags = this.heldFlags;
    for (const mod of [...this.heldModifiers].reverse()) {
      flags &= ~mod.flag;
      ops.push({ t: 'key', code: mod.code, down: false, flags });
    }
    this.heldButton = null;
    this.heldFlags = 0;
    this.heldModifiers = [];
    if (ops.length && this.platform === 'darwin') {
      try {
        await this.run(ops);
      } catch {
        // ignore
      }
    }
    return ops.length;
  }

  async executeDesktopAction(name, args = {}) {
    const a = args && typeof args === 'object' ? args : {};
    const flags = this.heldFlags;

    switch (name) {
      case 'take_screenshot':
        return { status: 'ok' };

      case 'wait': {
        const seconds = Math.max(0.2, Math.min(30, Number(a.seconds ?? 2)));
        await sleep(seconds * 1000);
        return { status: 'ok', waited_seconds: seconds };
      }

      case 'click':
      case 'double_click':
      case 'triple_click':
      case 'right_click':
      case 'middle_click': {
        const p = this.pointFromArgs(a);
        const button = name === 'right_click' ? 'right' : name === 'middle_click' ? 'middle' : 'left';
        const clicks = name === 'triple_click' ? 3 : name === 'double_click' ? 2 : 1;
        await this.run(clickOps({ ...p, button, clicks, flags }));
        await sleep(200);
        return { status: 'ok', x: p.x, y: p.y };
      }

      case 'move': {
        const p = this.pointFromArgs(a);
        const b = this.heldButton ? BUTTONS[this.heldButton] : null;
        await this.run([{ t: 'mouse', type: b ? b.drag : CG.MOVED, x: p.x, y: p.y, button: b ? b.button : CG.BUTTON_LEFT, flags }]);
        await sleep(120);
        return { status: 'ok', x: p.x, y: p.y };
      }

      case 'mouse_down': {
        const p = this.pointFromArgs(a);
        await this.run([
          { t: 'mouse', type: CG.MOVED, x: p.x, y: p.y, button: CG.BUTTON_LEFT, flags },
          { t: 'delay', s: 0.03 },
          { t: 'mouse', type: CG.LEFT_DOWN, x: p.x, y: p.y, button: CG.BUTTON_LEFT, clickState: 1, flags },
        ]);
        this.heldButton = 'left';
        await sleep(120);
        return { status: 'ok', x: p.x, y: p.y };
      }

      case 'mouse_up': {
        const p = this.pointFromArgs(a);
        const ops = [];
        if (this.heldButton) {
          ops.push({ t: 'mouse', type: CG.LEFT_DRAGGED, x: p.x, y: p.y, button: CG.BUTTON_LEFT, flags });
          ops.push({ t: 'delay', s: 0.03 });
        }
        ops.push({ t: 'mouse', type: CG.LEFT_UP, x: p.x, y: p.y, button: CG.BUTTON_LEFT, clickState: 1, flags });
        await this.run(ops);
        this.heldButton = null;
        await sleep(150);
        return { status: 'ok', x: p.x, y: p.y };
      }

      case 'drag_and_drop': {
        if (!hasCoord(a, 'start_x', 'start_y') || !hasCoord(a, 'end_x', 'end_y')) {
          throw new Error('drag_and_drop 缺少 start_x/start_y/end_x/end_y');
        }
        const from = this.toScreenPoint(a.start_x, a.start_y);
        const to = this.toScreenPoint(a.end_x, a.end_y);
        await this.run(dragOps({ from, to, flags }));
        await sleep(250);
        return { status: 'ok', from, to };
      }

      case 'scroll': {
        const p = this.pointFromArgs(a);
        // magnitude 以截图像素计，换算成屏幕逻辑点
        const scale = this.lastCapture && this.lastCapture.imageWidth
          ? this.lastCapture.logicalWidth / this.lastCapture.imageWidth
          : 1;
        const pixels = Number(a.magnitude_in_pixels ?? a.magnitude ?? 300) * scale;
        const { ops } = scrollOps({ x: p.x, y: p.y, direction: a.direction, pixels, flags });
        await this.run(ops);
        await sleep(250);
        return { status: 'ok', x: p.x, y: p.y, direction: a.direction || 'down' };
      }

      case 'type': {
        const text = String(a.text ?? '');
        if (hasCoord(a)) {
          const p = this.toScreenPoint(a.x, a.y);
          await this.run(clickOps({ ...p, flags }));
          await sleep(150);
        }
        await this.typeText(text, Boolean(a.press_enter));
        return { status: 'ok', typed_length: text.length, press_enter: Boolean(a.press_enter) };
      }

      case 'press_key':
        await this.pressCombo(a.key ?? a.keys, 'press');
        await sleep(150);
        return { status: 'ok', key: a.key ?? a.keys };

      case 'hotkey':
        await this.pressCombo(a.keys ?? a.key, 'press');
        await sleep(200);
        return { status: 'ok', keys: a.keys ?? a.key };

      case 'key_down':
        await this.pressCombo(a.key ?? a.keys, 'down');
        await sleep(60);
        return { status: 'ok', key: a.key ?? a.keys, held: this.heldModifiers.map((m) => m.name) };

      case 'key_up':
        await this.pressCombo(a.key ?? a.keys, 'up');
        await sleep(60);
        return { status: 'ok', key: a.key ?? a.keys, held: this.heldModifiers.map((m) => m.name) };

      case 'long_press': {
        const p = this.pointFromArgs(a);
        const seconds = Math.max(0.3, Math.min(10, Number(a.seconds ?? 1.5)));
        await this.run([
          { t: 'mouse', type: CG.MOVED, x: p.x, y: p.y, button: CG.BUTTON_LEFT, flags },
          { t: 'mouse', type: CG.LEFT_DOWN, x: p.x, y: p.y, button: CG.BUTTON_LEFT, clickState: 1, flags },
          { t: 'delay', s: seconds },
          { t: 'mouse', type: CG.LEFT_UP, x: p.x, y: p.y, button: CG.BUTTON_LEFT, clickState: 1, flags },
        ]);
        return { status: 'ok', x: p.x, y: p.y, seconds };
      }

      // 以下为浏览器环境专属动作的兜底实现（桌面环境一般不会出现）
      case 'navigate': {
        const url = String(a.url || '');
        if (!url) throw new Error('navigate 缺少 url');
        await this.pressCombo(['command', 'l'], 'press');
        await sleep(200);
        await this.typeText(url, true);
        return { status: 'ok', url };
      }
      case 'go_back':
        await this.pressCombo(['command', '['], 'press');
        await sleep(300);
        return { status: 'ok' };
      case 'go_forward':
        await this.pressCombo(['command', ']'], 'press');
        await sleep(300);
        return { status: 'ok' };

      default:
        throw new Error(`不支持的桌面动作：${name}`);
    }
  }
}

module.exports = {
  KEYCODES,
  MODIFIERS,
  CG,
  resolveKeyToken,
  parseKeyCombo,
  splitCombo,
  opsToJxa,
  clickOps,
  dragOps,
  scrollOps,
  keyComboOps,
  denormalizeCoord,
  execFileAsync,
  runJxa,
  MacOSAutomation,
};
