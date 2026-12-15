'use strict';

/**
 * 用真实的 @google/genai SDK + 假的 Electron session.fetch，验证：
 *  - httpOptions.fetch 生效（请求不会绕过代理桥接）
 *  - 请求路径、API Key 头、请求体格式
 *  - 停止时 AbortSignal 能传到底层 fetch
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { ComputerUseAgent } = require('../src/main/computer-use-agent');

function automation() {
  return {
    async captureScreenPngBase64() {
      return { base64: 'iVBORw0KGgo=', mimeType: 'image/png', logicalWidth: 1440, logicalHeight: 900, imageWidth: 1440, imageHeight: 900 };
    },
    async executeDesktopAction() {
      return { status: 'ok' };
    },
    async releaseAll() {},
  };
}

test('真实 SDK：请求经过桥接 fetch，格式正确', async () => {
  const requests = [];
  const sessionFetch = async (url, init) => {
    requests.push({ url, init, body: JSON.parse(Buffer.from(init.body).toString('utf8')) });
    const n = requests.length;
    const payload = n === 1
      ? { id: 'int-1', status: 'requires_action', steps: [{ type: 'function_call', id: 'call-1', name: 'click', arguments: { x: 500, y: 500 } }] }
      : { id: 'int-2', status: 'completed', steps: [{ type: 'model_output', content: [{ type: 'text', text: '已完成' }] }] };
    return new Response(JSON.stringify(payload), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  const agent = new ComputerUseAgent({ automation: automation(), fetchImpl: sessionFetch });
  const r = await agent.start('new', { apiKey: 'test-key', model: 'gemini-4-hydrogen', maxTurns: 3, prompt: '测试', hideDuringAction: false });
  assert.equal(r.status, 'completed', r.message);
  assert.equal(r.message, '已完成');
  assert.equal(requests.length, 2);
  const [first, second] = requests;
  assert.match(first.url, /^https:\/\/generativelanguage\.googleapis\.com\/v1(beta)?\/interactions/);
  const headerKeys = Object.fromEntries(Object.entries(first.init.headers).map(([k, v]) => [k.toLowerCase(), v]));
  assert.equal(headerKeys['x-goog-api-key'], 'test-key');
  assert.equal(first.body.model, 'gemini-4-hydrogen');
  assert.deepEqual(first.body.tools, [{ type: 'computer_use', environment: 'desktop', enable_prompt_injection_detection: true }]);
  assert.equal(first.body.input[0].type, 'text');
  assert.equal(first.body.input[1].type, 'image');
  assert.equal(second.body.previous_interaction_id, 'int-1');
  assert.equal(second.body.input[0].type, 'function_result');
  assert.equal(second.body.input[0].call_id, 'call-1');
  assert.ok(first.init.signal, '底层 fetch 应收到 AbortSignal');
});

test('真实 SDK：停止会中止进行中的底层请求', async () => {
  let signal = null;
  const sessionFetch = (url, init) => new Promise((_, reject) => {
    signal = init.signal;
    init.signal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })));
  });
  const agent = new ComputerUseAgent({ automation: automation(), fetchImpl: sessionFetch });
  const p = agent.start('new', { apiKey: 'k', prompt: 'x', hideDuringAction: false });
  await new Promise((r) => setTimeout(r, 100));
  assert.ok(signal, 'fetch 应已被调用');
  agent.stop('stop');
  const r = await p;
  assert.equal(r.status, 'stopped');
  assert.equal(signal.aborted, true);
});

test('真实 SDK：HTTP 错误会被翻译成可读提示', async () => {
  const sessionFetch = async () => new Response(JSON.stringify({ error: { code: 404, message: 'models/gemini-x is not found', status: 'NOT_FOUND' } }), {
    status: 404, headers: { 'content-type': 'application/json' },
  });
  const agent = new ComputerUseAgent({ automation: automation(), fetchImpl: sessionFetch });
  const r = await agent.start('new', { apiKey: 'k', model: 'gemini-x', prompt: 'x', hideDuringAction: false });
  assert.equal(r.status, 'error');
  console.log('    错误提示示例：', r.message.slice(0, 200));
  assert.match(r.message, /HTTP 404 models\/gemini-x is not found（模型或接口不存在/);
  assert.ok(!r.message.includes('{"error"'));
});
