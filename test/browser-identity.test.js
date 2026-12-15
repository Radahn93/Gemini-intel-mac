'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const id = require('../src/main/browser-identity');

test('识别 Google 登录页、拒绝页与静默检查', () => {
  assert.ok(id.isSigninUrl('https://accounts.google.com/v3/signin/identifier?continue=x'));
  assert.ok(!id.isSigninUrl('http://accounts.google.com/'));
  assert.ok(!id.isSigninUrl('https://accounts.google.com.evil.com/'));
  assert.ok(id.isSigninRejectedUrl('https://accounts.google.com/v3/signin/rejected?x=1'));
  assert.ok(id.isSigninRejectedUrl('https://accounts.google.com/signin/rejected'));
  assert.ok(!id.isSigninRejectedUrl('https://accounts.google.com/v3/signin/identifier'));
  assert.ok(id.isPassiveSigninCheck('https://accounts.google.com/ServiceLogin?passive=1209600&continue=https://gemini.google.com/app'));
  assert.ok(!id.isPassiveSigninCheck('https://accounts.google.com/ServiceLogin?continue=https://gemini.google.com/app'));
});

test('Gemini 来源判断', () => {
  assert.ok(id.isGeminiUrl('https://gemini.google.com/app/abc'));
  assert.ok(id.isGeminiOrigin('https://gemini.google.com'));
  assert.ok(!id.isGeminiOrigin('https://gemini.google.com.evil.io'));
  assert.ok(!id.isGeminiOrigin('https://accounts.google.com'));
});

test('应用内弹窗白名单', () => {
  assert.ok(id.isGoogleAuthOrAppUrl('https://accounts.google.com/o/oauth2/auth'));
  assert.ok(id.isGoogleAuthOrAppUrl('https://www.google.com/accounts/SetSID?x'));
  assert.ok(!id.isGoogleAuthOrAppUrl('https://docs.google.com/document/d/1'));
  assert.ok(!id.isGoogleAuthOrAppUrl('https://example.com/signin'));
  assert.ok(!id.isGoogleAuthOrAppUrl('http://accounts.google.com/'));
});

test('外部链接协议白名单（防止 file:/自定义协议被网页触发）', () => {
  assert.ok(id.isSafeExternalUrl('https://example.com'));
  assert.ok(id.isSafeExternalUrl('mailto:a@b.c'));
  for (const bad of ['file:///etc/passwd', 'javascript:alert(1)', 'smb://x/y', 'x-apple.systempreferences:foo', 'about:blank', 'not a url']) {
    assert.ok(!id.isSafeExternalUrl(bad), bad);
  }
});

test('Firefox UA 按发布节奏推算版本号', () => {
  assert.equal(id.estimateFirefoxMajor(new Date('2024-07-09T12:00:00Z')), 128);
  assert.equal(id.estimateFirefoxMajor(new Date('2026-12-14T00:00:00Z')), 159);
  assert.equal(id.estimateFirefoxMajor(new Date('2020-01-01T00:00:00Z')), 128);
  const ua = id.buildFirefoxUserAgent(new Date('2026-12-14T00:00:00Z'));
  assert.match(ua, /^Mozilla\/5\.0 \(Macintosh; Intel Mac OS X 10\.15; rv:159\.0\) Gecko\/20100101 Firefox\/159\.0$/);
  assert.ok(!/Chrome|Electron/.test(ua));
});

test('请求头改写：去掉 client hints、替换 UA（大小写不敏感）', () => {
  const h = { 'User-Agent': 'x', 'sec-ch-ua': 'a', 'Sec-CH-UA-Platform': 'b', 'sec-ch-ua-mobile': '?0', Accept: '*/*' };
  const out = id.withUserAgentHeader(id.stripClientHintHeaders(h), 'FF');
  assert.deepEqual(out, { Accept: '*/*', 'User-Agent': 'FF' });
  assert.deepEqual(id.withUserAgentHeader({ 'user-agent': 'old' }, 'new'), { 'User-Agent': 'new' });
});
