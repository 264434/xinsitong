/**
 * 结构化槽位单测：从工具入参吸收、渲染成状态行
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert');
const slots = require('../server/slots.js');

test('空槽位不渲染任何内容', () => {
  const s = slots.create();
  assert.strictEqual(s.render(), '');
});

test('从工具入参吸收并渲染成中文状态', () => {
  const s = slots.create();
  s.merge({ cityKey: 'hangzhou', grossMonthly: 22000, hfRate: 0.12 });
  const text = s.render();
  assert.match(text, /城市=杭州/);
  assert.match(text, /月薪=22,000 元/);
  assert.match(text, /公积金=12%/);
  assert.match(text, /不要再重复追问/);
});

test('只吸收白名单字段，忽略未知参数', () => {
  const s = slots.create();
  s.merge({ cityKey: 'shenzhen', foo: 'bar', question: '要问吗' });
  assert.strictEqual(s.state.cityKey, 'shenzhen');
  assert.strictEqual(s.state.foo, undefined);
  assert.strictEqual(s.state.question, undefined);
});

test('后值覆盖前值（用户改口）', () => {
  const s = slots.create();
  s.merge({ grossMonthly: 20000 });
  s.merge({ grossMonthly: 22000 });
  assert.match(s.render(), /月薪=22,000 元/);
});

test('空字符串与 null 不写入', () => {
  const s = slots.create();
  s.merge({ cityKey: '', hfRate: null, grossMonthly: 0 });
  assert.strictEqual(s.state.cityKey, undefined);
  assert.strictEqual(s.state.hfRate, undefined);
  assert.strictEqual(s.state.grossMonthly, 0);
});

test('识别不了的城市原样输出', () => {
  const s = slots.create();
  s.merge({ cityKey: 'atlantis' });
  assert.match(s.render(), /城市=atlantis/);
});
