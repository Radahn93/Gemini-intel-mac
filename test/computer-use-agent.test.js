'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  ComputerUseAgent, extractFunctionCalls, extractTextFromInteraction, classifySafetyDecision, createBridgedFetch,
} = require('../src/main/computer-use-agent');

function fakeAutomation() {
  return {
    actions: [],
    released: 0,
    async captureScreenPngBase64() {
      return { base64: 'AAAA', mimeType: 'image/png', logicalWidth: 1440, logicalHeight: 900, imageWidth: 1440, imageHeight: 900 };
    },
    async executeDesktopAction(name, args) {
      this.actions.push([name, args]);
      if (name === 'explode') throw new Error('boom');
      return { status: 'ok' };
    },
    async releaseAll() {
      this.released += 1;
    },
  };
}

/** responses: 依次返回的 interaction；也可以是 (params) => interaction */
function fakeClient(responses) {
  const calls = [];
  return {
    calls,
    client: {
      interactions: {
        create: async (params, options) => {
          calls.push({ params, options });
          const next = responses.shift();
          if (!next) throw new Error('no more responses');
          return typeof next === 'function' ? next(params, options) : next;
        },
      },
    },
  };
}

const fc = (id, name, args = {}) => ({ type: 'function_call', id, name, arguments: args });
const text = (t) => ({ type: 'model_output', content: [{ type: 'text', text: t }] });

function makeAgent(responses, extra = {}) {
  const automation = fakeAutomation();
  const events = [];
  const fake = fakeClient(responses);
  const hooks = { prepare: 0, attention: 0, end: 0 };
  const agent = new ComputerUseAgent({
    automation,
    onEvent: (e) => {
      events.push(e);
      if (e.type === 'confirmation_required' && extra.onConfirm) extra.onConfirm(agent, e);
    },
    hooks: {
      prepareForAction: async () => { hooks.prepare += 1; },
      requestUserAttention: async () => { hooks.attention += 1; },
      onTaskEnd: async () => { hooks.end += 1; },
    },
    createClient: () => fake.client,
    requestTimeoutMs: extra.requestTimeoutMs || 5000,
  });
  return { agent, automation, events, fake, hooks };
}

const BASE = { apiKey: 'k', model: 'gemini-4-hydrogen', maxTurns: 5, hideDuringAction: true, promptInjectionDetection: true };
const finished = (events) => events.find((e) => e.type === 'finished');

test('解析：只取最近一次输入之后的 function_call，避免重复执行历史动作', () => {
  const interaction = {
    steps: [
      fc('old', 'click', { x: 1, y: 1 }),
      { type: 'function_result', call_id: 'old' },
      text('好的'),
      fc('new', 'type', '{"text":"hi"}'),
    ],
  };
  const calls = extractFunctionCalls(interaction);
  assert.deepEqual(calls.map((c) => c.id), ['new']);
  assert.deepEqual(calls[0].arguments, { text: 'hi' });
  assert.equal(extractTextFromInteraction(interaction), '好的');
  assert.equal(extractTextFromInteraction({ output_text: ' done ' }), 'done');
});

test('安全决策分类：未知取值按需要确认处理', () => {
  assert.equal(classifySafetyDecision(undefined), 'none');
  assert.equal(classifySafetyDecision({ decision: 'require_confirmation' }), 'confirm');
  assert.equal(classifySafetyDecision({ decision: 'block' }), 'block');
  assert.equal(classifySafetyDecision({ decision: 'BLOCKED' }), 'block');
  assert.equal(classifySafetyDecision({ decision: 'something_new' }), 'confirm');
  assert.equal(classifySafetyDecision({ decision: 'allowed' }), 'none');
});

test('完整循环：执行动作、回传 function_result、带 previous_interaction_id', async () => {
  const { agent, automation, events, fake, hooks } = makeAgent([
    { id: 'i1', steps: [fc('c1', 'click', { x: 10, y: 20, intent: '点按钮' })] },
    { id: 'i2', steps: [{ type: 'function_result', call_id: 'c1' }, text('完成了')] },
  ]);
  const result = await agent.start('new', { ...BASE, prompt: '点一下' });
  assert.equal(result.status, 'completed');
  assert.deepEqual(automation.actions, [['click', { x: 10, y: 20, intent: '点按钮' }]]);
  const [first, second] = fake.calls;
  assert.equal(first.params.tools[0].type, 'computer_use');
  assert.equal(first.params.tools[0].environment, 'desktop');
  assert.equal(first.params.tools[0].enable_prompt_injection_detection, true);
  assert.equal(first.params.input[1].type, 'image');
  assert.ok(first.options.fetch_options.signal instanceof AbortSignal);
  assert.equal(second.params.previous_interaction_id, 'i1');
  assert.equal(second.params.input[0].type, 'function_result');
  assert.equal(second.params.input[0].call_id, 'c1');
  assert.equal(second.params.input[0].name, 'click');
  assert.ok(second.params.tools && second.params.system_instruction);
  assert.equal(finished(events).message, '完成了');
  assert.equal(finished(events).canContinue, true);
  assert.equal(automation.released, 1);
  assert.equal(hooks.prepare, 1);
  assert.equal(hooks.end, 1);
  assert.equal(agent.isRunning(), false);
});

test('动作执行失败会把错误回传给模型而不是中断任务', async () => {
  const { agent, fake } = makeAgent([
    { id: 'i1', steps: [fc('c1', 'explode')] },
    { id: 'i2', steps: [text('换个办法')] },
  ]);
  const r = await agent.start('new', { ...BASE, prompt: 'x' });
  assert.equal(r.status, 'completed');
  const payload = JSON.parse(fake.calls[1].params.input[0].result[0].text);
  assert.equal(payload.status, 'error');
  assert.equal(payload.error, 'boom');
});

test('require_confirmation：同意后带 safety_acknowledgement，并重新隐藏窗口交还焦点', async () => {
  const { agent, fake, hooks } = makeAgent([
    { id: 'i1', steps: [fc('c1', 'click', { x: 1, y: 1, safety_decision: { decision: 'require_confirmation', explanation: '要付款' } })] },
    { id: 'i2', steps: [text('ok')] },
  ], { onConfirm: (a) => setImmediate(() => a.resolveConfirmation(true)) });
  const r = await agent.start('new', { ...BASE, prompt: 'x' });
  assert.equal(r.status, 'completed');
  const payload = JSON.parse(fake.calls[1].params.input[0].result[0].text);
  assert.equal(payload.safety_acknowledgement, true);
  assert.equal(hooks.attention, 1);
  assert.equal(hooks.prepare, 2);
});

test('require_confirmation：拒绝则终止且不执行动作', async () => {
  const { agent, automation } = makeAgent([
    { id: 'i1', steps: [fc('c1', 'click', { x: 1, y: 1, safety_decision: { decision: 'require_confirmation' } })] },
  ], { onConfirm: (a) => setImmediate(() => a.resolveConfirmation(false)) });
  const r = await agent.start('new', { ...BASE, prompt: 'x' });
  assert.equal(r.status, 'stopped');
  assert.equal(automation.actions.length, 0);
});

test('block：直接拦截', async () => {
  const { agent, automation } = makeAgent([
    { id: 'i1', steps: [fc('c1', 'click', { x: 1, y: 1, safety_decision: { decision: 'block', explanation: '注入' } })] },
  ]);
  const r = await agent.start('new', { ...BASE, prompt: 'x' });
  assert.equal(r.status, 'blocked');
  assert.match(r.message, /注入/);
  assert.equal(automation.actions.length, 0);
});

test('达到轮数上限后可「继续执行」剩余动作；最后一次响应也会被检查', async () => {
  const { agent, automation, fake } = makeAgent([
    { id: 'i1', steps: [fc('c1', 'click', { x: 1, y: 1 })] },
    { id: 'i2', steps: [fc('c2', 'click', { x: 2, y: 2 })] },
    { id: 'i3', steps: [text('全部完成')] },
  ]);
  const r1 = await agent.start('new', { ...BASE, maxTurns: 1, prompt: 'x' });
  assert.equal(r1.status, 'limit_reached');
  assert.equal(agent.getStatus().canResume, true);
  assert.equal(automation.actions.length, 1);
  const r2 = await agent.start('resume', { ...BASE, maxTurns: 1 });
  assert.equal(r2.status, 'completed');
  assert.deepEqual(automation.actions.map((a) => a[1].x), [1, 2]);
  assert.equal(fake.calls[2].params.previous_interaction_id, 'i2');
  assert.equal(agent.getStatus().canResume, false);
});

test('maxTurns=1 且模型在最后一次响应里收尾时，判定为完成而非达到上限', async () => {
  const { agent } = makeAgent([
    { id: 'i1', steps: [fc('c1', 'click', { x: 1, y: 1 })] },
    { id: 'i2', steps: [text('done')] },
  ]);
  const r = await agent.start('new', { ...BASE, maxTurns: 1, prompt: 'x' });
  assert.equal(r.status, 'completed');
});

test('延续上下文：新指令带上一轮的 previous_interaction_id', async () => {
  const { agent, fake } = makeAgent([
    { id: 'i1', steps: [text('你想打开哪个文件？')] },
    { id: 'i2', steps: [text('好的')] },
  ]);
  await agent.start('new', { ...BASE, prompt: '打开文件' });
  await agent.start('continue', { ...BASE, prompt: '第一个' });
  assert.equal(fake.calls[1].params.previous_interaction_id, 'i1');
  assert.equal(fake.calls[1].params.input[0].text, '第一个');
});

test('停止：正在等待的 API 请求会被立即打断，并中止底层 fetch', async () => {
  let seenSignal = null;
  const { agent } = makeAgent([
    (params, options) => {
      seenSignal = options.fetch_options.signal;
      return new Promise(() => {}); // 永不返回
    },
  ]);
  const p = agent.start('new', { ...BASE, prompt: 'x' });
  await new Promise((r) => setTimeout(r, 30));
  const t0 = Date.now();
  agent.stop('测试停止');
  const r = await p;
  assert.equal(r.status, 'stopped');
  assert.ok(Date.now() - t0 < 500);
  assert.equal(seenSignal.aborted, true);
});

test('请求超时会给出明确提示', async () => {
  const { agent } = makeAgent([(params, options) => new Promise((_, reject) => {
    options.fetch_options.signal.addEventListener('abort', () => reject(new Error('aborted')));
  })], { requestTimeoutMs: 50 });
  const r = await agent.start('new', { ...BASE, prompt: 'x' });
  assert.equal(r.status, 'error');
  assert.match(r.message, /超时/);
});

test('start 参数校验同步抛错（IPC 能把错误返回给界面）', () => {
  const { agent } = makeAgent([]);
  assert.throws(() => agent.start('new', { ...BASE, apiKey: '' , prompt: 'x' }), /API Key/);
  assert.throws(() => agent.start('new', { ...BASE, prompt: '  ' }), /任务指令/);
  assert.throws(() => agent.start('resume', BASE), /没有可继续/);
  assert.throws(() => agent.start('continue', { ...BASE, prompt: 'x' }), /没有可延续/);
});

test('同一 call id 不会被执行两次', async () => {
  const { agent, automation } = makeAgent([
    { id: 'i1', steps: [fc('c1', 'click', { x: 1, y: 1 })] },
    { id: 'i2', steps: [fc('c1', 'click', { x: 1, y: 1 }), fc('c2', 'wait')] },
    { id: 'i3', steps: [text('ok')] },
  ]);
  await agent.start('new', { ...BASE, prompt: 'x' });
  assert.deepEqual(automation.actions.map((a) => a[0]), ['click', 'wait']);
});

test('fetch 桥接：Request 对象的请求头、body、signal 都被正确转交', async () => {
  let got = null;
  const bridged = createBridgedFetch(async (url, init) => {
    got = { url, init };
    return new Response('{}', { status: 200 });
  });
  const ac = new AbortController();
  const req = new Request('https://example.com/v1beta/interactions', {
    method: 'POST',
    headers: new Headers({ 'x-goog-api-key': 'k', 'content-type': 'application/json' }),
    body: '{"a":1}',
    signal: ac.signal,
  });
  await bridged(req, { headers: new Headers({ 'x-extra': '1' }) });
  assert.equal(got.url, 'https://example.com/v1beta/interactions');
  assert.equal(got.init.method, 'POST');
  assert.equal(got.init.headers['x-goog-api-key'], 'k');
  assert.equal(got.init.headers['x-extra'], '1');
  assert.equal(Buffer.from(got.init.body).toString(), '{"a":1}');
  assert.equal(got.init.signal, req.signal);
});

test('安全确认预览：buildActionPreview 附带截屏 dataUrl 与归一化点击坐标', () => {
  const { buildActionPreview } = require('../src/main/computer-use-agent');
  const p = buildActionPreview(
    { base64: 'AAAA', mimeType: 'image/png', logicalWidth: 1440, logicalHeight: 900 },
    { x: 412, y: 611 },
  );
  assert.equal(p.dataUrl, 'data:image/png;base64,AAAA');
  assert.equal(p.normX, 0.412);
  assert.equal(p.normY, 0.611);
  assert.equal(p.logicalWidth, 1440);
  assert.equal(buildActionPreview(null, { x: 100, y: 200 }), null);
});
