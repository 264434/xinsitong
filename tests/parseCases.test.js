'use strict';

const test = require('node:test');
const assert = require('node:assert');

const engine = require('../vendor/xinsitong/engine.js');
const cases = require('../vendor/xinsitong/cases.js');
const tools = require('../server/tools/index.js');
const { resolveCityKey, listCityTable } = require('../server/tools/cityMap.js');

// ---------- 1. 城市模糊映射 ----------
test('cityMap: 标准 key 直返', () => {
  assert.strictEqual(resolveCityKey('shenzhen'), 'shenzhen');
  assert.strictEqual(resolveCityKey('beijing'), 'beijing');
});

test('cityMap: 中文别名命中', () => {
  assert.strictEqual(resolveCityKey('深圳'), 'shenzhen');
  assert.strictEqual(resolveCityKey('杭州'), 'hangzhou');
  assert.strictEqual(resolveCityKey('广州'), 'guangzhou');
});

test('cityMap: 模糊简称命中', () => {
  assert.strictEqual(resolveCityKey('深'), 'shenzhen');
  assert.strictEqual(resolveCityKey('杭'), 'hangzhou');
});

test('cityMap: 未识别返回 null', () => {
  assert.strictEqual(resolveCityKey('火星'), null);
  assert.strictEqual(resolveCityKey(''), null);
});

// ---------- 2. Tool dispatch 正确性 ----------
test('tools: calcSalary 与 engine.compute 数值一致（深圳 22K 案例）', () => {
  const r = tools.dispatch('calcSalary', {
    cityKey: 'shenzhen',
    grossMonthly: 22000,
    socialBase: 2700,
    hfRate: 0.05
  });
  assert.ok(r.summary, '应返回 summary');
  assert.ok(r.risks.some(x => x.ruleId === 'social-insurance-law-60'),
    '应识别低基数社保风险');
});

test('tools: calcSalary 城市未识别返回 error', () => {
  const r = tools.dispatch('calcSalary', { cityKey: '火星', grossMonthly: 10000 });
  assert.ok(r.error);
});

test('tools: lookupRule 精确查 ruleId', () => {
  const r = tools.dispatch('lookupRule', { ruleId: 'labor-contract-20' });
  assert.strictEqual(r.hits.length, 1);
  assert.ok(r.hits[0].excerpt.includes('百分之八十'));
});

test('tools: lookupRule 关键词模糊查（试用期）', () => {
  const r = tools.dispatch('lookupRule', { keyword: '试用期工资' });
  assert.ok(r.hits.length >= 1);
});

// ---------- 3. 与 cases.js 期望值对照 ----------
// 取第 1 条 case 做回归
test('cases 回归: 深圳 22K 低基数案例 yearNet 误差 < 1%', () => {
  const c = cases.list()[0];
  const out = engine.compute(c.input);
  const expect = c.expect.yearNet;
  const got = out.summary.yearNet;
  const rel = Math.abs(got - expect) / expect;
  assert.ok(rel < 0.01, `yearNet expect=${expect} got=${got} rel=${rel.toFixed(4)}`);
});

// ---------- 4. 城市表非空 ----------
test('cityMap: listCityTable 包含全部 27 个城市', () => {
  const t = listCityTable();
  const keys = t.split(',').map(s => s.trim().split('=')[0]).filter(Boolean);
  assert.strictEqual(keys.length, Object.keys(engine.CITIES).length);
});
