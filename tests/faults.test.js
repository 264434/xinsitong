/**
 * 故障表单测：技术异常 → 用户可读文案
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert');

const faults = require('../server/faults.js');

const err = (status, message, extra) => Object.assign(new Error(message || ''), { status }, extra);

test('429 限流：给出繁忙提示且可续跑', () => {
  const r = faults.toUserText(err(429, 'rate limited'));
  assert.strictEqual(r.code, 'RATE_LIMIT');
  assert.strictEqual(r.retryable, true);
  assert.ok(!/rate limited/i.test(r.message));
});

test('上游断流：terminated 不暴露给用户', () => {
  const r = faults.toUserText(err(502, 'LLM 流式读取失败：terminated'));
  assert.strictEqual(r.code, 'UPSTREAM_DOWN');
  assert.ok(!/terminated/i.test(r.message), '不能出现技术原文');
  assert.ok(/继续上次回答/.test(r.message), '要告诉用户能续跑');
});

test('鉴权失败：不可续跑，指向配置项', () => {
  const r = faults.toUserText(err(401, 'bad key'));
  assert.strictEqual(r.code, 'AUTH');
  assert.strictEqual(r.retryable, false);
  assert.ok(/API Key/.test(r.message));
});

test('自家中文错误原样保留（更具体）', () => {
  const r = faults.toUserText(err(503, '所有模型当前都不可用（尝试了 3 个目标 / 6 次请求）：glm-main 503'));
  assert.strictEqual(r.code, 'UPSTREAM_DOWN');
  assert.ok(r.message.startsWith('所有模型当前都不可用'), '中文错误不被泛化');
});

test('超时与取消分别归类', () => {
  assert.strictEqual(faults.toUserText(err(504, 'timeout')).code, 'TIMEOUT');
  assert.strictEqual(faults.toUserText(err(499, 'aborted')).code, 'CANCEL');
});

test('队列满与超轮数', () => {
  assert.strictEqual(faults.toUserText({ code: 'QUEUE_FULL', status: 503, message: '' }).code, 'QUEUE_FULL');
  assert.strictEqual(faults.toUserText({ code: 'MAX_ROUNDS', status: 500, message: '' }).code, 'MAX_ROUNDS');
});

test('未知异常兜底为可重试，且不留空文案', () => {
  const r = faults.toUserText(new Error('something weird'));
  assert.strictEqual(r.code, 'UNKNOWN');
  assert.strictEqual(r.retryable, true);
  assert.ok(r.message.length > 0);
  assert.strictEqual(faults.toUserText(null).code, 'UNKNOWN');
});

test('故障表覆盖七类已知故障且无重复 code', () => {
  const codes = faults.list().map(r => r.code);
  const need = ['RATE_LIMIT', 'UPSTREAM_DOWN', 'AUTH', 'BAD_REQUEST', 'CANCEL', 'TIMEOUT', 'QUEUE_FULL', 'MAX_ROUNDS', 'UNKNOWN'];
  for (const c of need) assert.ok(codes.includes(c), '缺 ' + c);
  assert.strictEqual(new Set(codes).size, codes.length);
});
