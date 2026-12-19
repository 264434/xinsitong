/**
 * 提示词单测：前缀必须稳定、城市表必须按需注入
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { buildStaticPrompt, cityTableHint, buildSystemPrompt } = require('../server/prompt.js');

test('静态前缀两次调用完全一致（可命中上游缓存）', () => {
  assert.strictEqual(buildStaticPrompt(), buildStaticPrompt());
});

test('静态前缀不含城市表', () => {
  const s = buildStaticPrompt();
  assert.ok(!/beijing=/.test(s), '静态前缀不应包含城市 key 表');
  assert.ok(!/【城市 key 列表】/.test(s));
});

test('城市表由 cityTableHint 单独提供', () => {
  const h = cityTableHint();
  assert.match(h, /【城市 key 列表】/);
  assert.match(h, /hangzhou=杭州/);
});

test('静态前缀不含请求级动态内容', () => {
  const s = buildStaticPrompt();
  assert.ok(!/已确定参数/.test(s));
  // 不能出现具体年月日或随机量
  assert.ok(!/\d{4}-\d{2}-\d{2}/.test(s));
});

test('不塞语义重复的长例子：静态前缀控制在 1200 字内', () => {
  assert.ok(buildStaticPrompt().length < 1200, '实际 ' + buildStaticPrompt().length);
});

test('buildSystemPrompt 兼容旧调用，等价于静态前缀', () => {
  assert.strictEqual(buildSystemPrompt(), buildStaticPrompt());
});

test('装配化：工具清单注入后前缀仍稳定，且控制在预算内', () => {
  const tools = require('../server/tools/index.js');
  const a = buildStaticPrompt(tools.hintsText());
  const b = buildStaticPrompt(tools.hintsText());
  assert.strictEqual(a, b, '每次请求必须完全一致，否则上游缓存失效');
  assert.ok(/【可用工具】/.test(a));
  for (const t of tools.ALL) assert.ok(a.includes(t.schema.function.name), '缺工具：' + t.schema.function.name);
  assert.ok(a.length < 1700, '含工具清单的静态前缀实际 ' + a.length + ' 字');
});
