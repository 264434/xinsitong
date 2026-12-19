/**
 * calcSalary 缴费基数口径：按最低/最高/实际工资，避免「按最低基数」被算成按全额工资
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert');
const calcSalary = require('../server/tools/calcSalary.js');
const engine = require('../vendor/xinsitong/engine.js');

const sz = engine.CITIES.shenzhen;
const tj = engine.CITIES.tianjin;

test('socialBaseMode=min：基数取城市下限，用户说「按最低基数」不再按全额工资算', () => {
  const r = calcSalary.run({ cityKey: 'shenzhen', grossMonthly: 22000, socialBaseMode: 'min' });
  assert.strictEqual(r.baseMode, 'min');
  assert.strictEqual(r.baseUsed, sz.minBase);
  assert.strictEqual(r.personal.pension, Math.round(sz.minBase * 0.08 * 100) / 100);
  // 深圳医保有自己的下限，应被独立夹取到 6727
  assert.strictEqual(r.personal.medical, Math.round(sz.rates.medical.minBase * 0.02 * 100) / 100);
});

test('socialBaseMode=max：基数取城市上限', () => {
  const r = calcSalary.run({ cityKey: 'tianjin', grossMonthly: 15000, socialBaseMode: 'max' });
  assert.strictEqual(r.baseUsed, tj.maxBase);
});

test('不传口径：按实际工资（与改动前行为一致）', () => {
  const r = calcSalary.run({ cityKey: 'tianjin', grossMonthly: 15000 });
  assert.strictEqual(r.baseMode, 'actual');
  assert.strictEqual(r.baseUsed, 15000);
});

test('显式 socialBase 优先于 socialBaseMode（用户给了明确数字）', () => {
  const r = calcSalary.run({ cityKey: 'tianjin', grossMonthly: 15000, socialBaseMode: 'min', socialBase: 8000 });
  assert.strictEqual(r.baseUsed, 8000);
});

test('未知城市：明确报错而不是用默认城市硬算', () => {
  const r = calcSalary.run({ cityKey: '火星', grossMonthly: 10000 });
  assert.ok(r.error);
});
