'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  parseKeyCombo, resolveKeyToken, opsToJxa, keyComboOps, scrollOps, clickOps, denormalizeCoord,
  MacOSAutomation, MODIFIERS, KEYCODES, CG,
} = require('../src/main/macos-automation');

const CMD = MODIFIERS.command.flag;
const SHIFT = MODIFIERS.shift.flag;

test('键名解析：Playwright / 口语化 / 符号', () => {
  assert.deepEqual(parseKeyCombo('Meta+A'), { modifiers: [MODIFIERS.command], flags: CMD, keyCode: KEYCODES.a, unknown: [] });
  assert.equal(parseKeyCombo(['Command', 'Space']).keyCode, KEYCODES.space);
  assert.equal(parseKeyCombo('Control+Shift+ArrowLeft').flags, MODIFIERS.control.flag | SHIFT);
  assert.equal(parseKeyCombo('Meta++').keyCode, KEYCODES['=']);
  assert.equal(parseKeyCombo('Meta++').flags, CMD | SHIFT);
  assert.equal(parseKeyCombo('+').keyCode, KEYCODES['=']);
  assert.equal(resolveKeyToken('Delete').code, 117); // 向前删除（与 Playwright/xdotool 一致）
  assert.equal(resolveKeyToken('Backspace').code, 51);
  assert.equal(resolveKeyToken('KeyQ').code, KEYCODES.q);
  assert.equal(resolveKeyToken('Digit7').code, KEYCODES[7]);
  assert.equal(resolveKeyToken('Page Down').code, 121);
  assert.equal(resolveKeyToken('ShiftLeft').type, 'modifier');
  assert.equal(resolveKeyToken(' ').code, KEYCODES.space);
  const upperA = resolveKeyToken('A');
  assert.equal(upperA.code, KEYCODES.a);
  assert.equal(upperA.flags, 0); // "Meta+A" = 全选，不能变成 ⌘⇧A
  assert.equal(resolveKeyToken('!').flags, SHIFT);
  assert.deepEqual(parseKeyCombo(['cmd', 'Meta+Shift+4']).flags, CMD | SHIFT);
  assert.deepEqual(parseKeyCombo('Hyper+Q').unknown, ['Hyper']);
});

test('组合键事件序列：先按修饰键，最后逆序松开', () => {
  const { ops } = keyComboOps(parseKeyCombo('Meta+Shift+4'), 'press');
  const keys = ops.filter((o) => o.t === 'key').map((o) => [o.code, o.down, o.flags]);
  assert.deepEqual(keys, [
    [55, true, CMD],
    [56, true, CMD | SHIFT],
    [KEYCODES[4], true, CMD | SHIFT],
    [KEYCODES[4], false, CMD | SHIFT],
    [56, false, CMD],
    [55, false, 0],
  ]);
});

test('已按住 Shift 时，按键不重复按/松 Shift', () => {
  const { ops } = keyComboOps(parseKeyCombo('a'), 'press', SHIFT);
  const keys = ops.filter((o) => o.t === 'key').map((o) => [o.code, o.down, o.flags]);
  assert.deepEqual(keys, [[KEYCODES.a, true, SHIFT], [KEYCODES.a, false, SHIFT]]);
});

test('JXA 生成只插入数字，非数字参数被清洗为 0', () => {
  const js = opsToJxa([{ t: 'mouse', type: 1, x: '1);$.NSTask.launch(', y: 2, button: 0 }, { t: 'delay', s: 'x' }]);
  assert.ok(js.includes('M(1,0,2,0,0,0);'));
  assert.ok(js.includes('delay(0);'));
  assert.ok(!js.includes('NSTask'));
  assert.throws(() => opsToJxa([{ t: 'shell' }]));
});

test('坐标反归一化与边界', () => {
  assert.equal(denormalizeCoord(0, 1440), 0);
  assert.equal(denormalizeCoord(500, 1440), 720);
  assert.equal(denormalizeCoord(999, 1440), 1439);
  assert.equal(denormalizeCoord(5000, 1440), 1439);
  assert.equal(denormalizeCoord(-3, 1440), 0);
  assert.equal(denormalizeCoord('abc', 1440), 0);
});

test('滚动：总量等于请求量、方向正确', () => {
  const sum = (ops, k) => ops.filter((o) => o.t === 'scroll').reduce((a, o) => a + o[k], 0);
  const down = scrollOps({ x: 1, y: 1, direction: 'down', pixels: 301 });
  assert.equal(sum(down.ops, 'dy'), -301);
  const left = scrollOps({ x: 1, y: 1, direction: 'left', pixels: 120 });
  assert.equal(sum(left.ops, 'dx'), 120);
  assert.throws(() => scrollOps({ x: 0, y: 0, direction: 'sideways' }));
});

test('双击带递增的 clickState', () => {
  const states = clickOps({ x: 1, y: 2, clicks: 2 }).filter((o) => o.t === 'mouse' && o.clickState).map((o) => [o.type, o.clickState]);
  assert.deepEqual(states, [[CG.LEFT_DOWN, 1], [CG.LEFT_UP, 1], [CG.LEFT_DOWN, 2], [CG.LEFT_UP, 2]]);
});

function makeAutomation() {
  const scripts = [];
  const store = { text: 'old text', html: '<b>old</b>', image: null };
  const clipboard = {
    availableFormats: () => (store.text || store.html ? ['text/plain', 'text/html'] : []),
    readText: () => store.text,
    readHTML: () => store.html,
    readRTF: () => '',
    readImage: () => ({ isEmpty: () => true }),
    writeText: (t) => { store.text = t; store.html = ''; },
    write: (d) => { store.text = d.text || ''; store.html = d.html || ''; },
    clear: () => { store.text = ''; store.html = ''; },
    writeImage: () => {},
  };
  const screen = {
    getPrimaryDisplay: () => ({ bounds: { x: 0, y: 0 }, size: { width: 1440, height: 900 }, scaleFactor: 2 }),
    getCursorScreenPoint: () => ({ x: 100, y: 200 }),
  };
  const automation = new MacOSAutomation({
    screen, nativeImage: {}, clipboard, platform: 'darwin',
    runScript: async (s) => { scripts.push(s); return { stdout: '' }; },
  });
  return { automation, scripts, store };
}

test('执行器：坐标换算、无坐标时使用当前光标', async () => {
  const { automation, scripts } = makeAutomation();
  const r = await automation.executeDesktopAction('click', { x: 500, y: 500 });
  assert.deepEqual([r.x, r.y], [720, 450]);
  assert.ok(scripts[0].includes('M(1,720,450,0,1,0);'));
  const r2 = await automation.executeDesktopAction('mouse_down', {});
  assert.deepEqual([r2.x, r2.y], [100, 200]); // 旧实现会点到 (0,0) —— 苹果菜单
});

test('执行器：mouse_down → move 使用拖拽事件 → mouse_up', async () => {
  const { automation, scripts } = makeAutomation();
  await automation.executeDesktopAction('mouse_down', { x: 100, y: 100 });
  await automation.executeDesktopAction('move', { x: 200, y: 200 });
  assert.ok(scripts[1].includes(`M(${CG.LEFT_DRAGGED},288,180,0,0,0);`));
  await automation.executeDesktopAction('mouse_up', { x: 200, y: 200 });
  assert.equal(automation.heldButton, null);
  await automation.executeDesktopAction('move', { x: 300, y: 300 });
  assert.ok(scripts[scripts.length - 1].includes(`M(${CG.MOVED},`));
});

test('执行器：key_down(Shift) 后点击带 Shift，releaseAll 会松开', async () => {
  const { automation, scripts } = makeAutomation();
  await automation.executeDesktopAction('key_down', { key: 'Shift' });
  await automation.executeDesktopAction('click', { x: 10, y: 10 });
  assert.ok(scripts[1].includes(`,1,${SHIFT});`));
  const released = await automation.releaseAll();
  assert.equal(released, 1);
  assert.ok(scripts[2].includes('K(56,false,0);'));
  assert.equal(automation.heldFlags, 0);
});

test('执行器：key_down(Meta+A) 后 key_up(Meta+A) 会松开 Command', async () => {
  const { automation, scripts } = makeAutomation();
  await automation.executeDesktopAction('key_down', { key: 'Meta+A' });
  assert.equal(automation.heldFlags, CMD);
  await automation.executeDesktopAction('key_up', { key: 'Meta+A' });
  assert.equal(automation.heldFlags, 0);
  assert.ok(scripts[1].includes('K(55,false,0);'));
});

test('执行器：type 粘贴后恢复原剪贴板（含 HTML）', async () => {
  const { automation, scripts, store } = makeAutomation();
  await automation.executeDesktopAction('type', { text: '你好 Gemini', press_enter: true });
  assert.ok(scripts[0].includes(`K(9,true,${CMD});`)); // ⌘V
  assert.ok(scripts[1].includes('K(36,true,0);')); // Return
  assert.equal(store.text, 'old text');
  assert.equal(store.html, '<b>old</b>');
});

test('执行器：未知按键与缺少拖拽坐标给出明确错误', async () => {
  const { automation } = makeAutomation();
  await assert.rejects(automation.executeDesktopAction('press_key', { key: 'Hyper' }), /无法识别的按键/);
  await assert.rejects(automation.executeDesktopAction('drag_and_drop', { start_x: 1 }), /缺少/);
  await assert.rejects(automation.executeDesktopAction('teleport', {}), /不支持的桌面动作/);
});
