/**
 * 数字核对单测：正文金额必须能对上工具结果
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert');

const verify = require('../server/verify.js');

const salary = {
  city: '深圳',
  summary: { firstMonthNet: 20652.59, avgNet: 19319.35, yearTax: 4210.8 },
  personalTotal: 3087.5,
  employerTotal: 6912.0,
  baseUsed: { social: 4492, housingFund: 2520 },
  risks: [{ level: 'low', ruleId: 'R1', title: '无风险' }]
};
const args = { cityKey: 'shenzhen', grossMonthly: 22000 };

test('正文金额都来自工具结果：通过', () => {
  const text = '深圳月薪22000，首月实发 20652.59 元，全年平均每月到手 19319.35 元，个税合计 4210.8 元。';
  const r = verify.check(text, { args, result: salary });
  assert.strictEqual(r.ok, true);
  assert.ok(r.checked >= 3);
});

test('正文把首月金额写错：必须抓出来', () => {
  const text = '首月实发 20352.59 元，全年平均到手 19319.35 元。';
  const r = verify.check(text, { args, result: salary });
  assert.strictEqual(r.ok, false);
  assert.strictEqual(r.mismatches.length >= 1, true);
  assert.ok(/20352/.test(r.mismatches[0].raw));
});

test('允许四舍五入与千分位：不误报', () => {
  const a = verify.check('首月到手约 20653 元。', { args, result: salary });
  assert.strictEqual(a.ok, true);
  const b = verify.check('首月到手 20,652.59 元。', { args, result: salary });
  assert.strictEqual(b.ok, true);
});

test('「约 2.07 万」这类粗粒度表述：不误报', () => {
  const r = verify.check('首月到手约 2.07 万，全年平均约 1.93 万。', { args, result: salary });
  assert.strictEqual(r.ok, true);
});

test('入参里的金额也算合法来源（用户给的月薪）', () => {
  const r = verify.check('你月薪 22000，首月到手 20652.59。', { args, result: salary });
  assert.strictEqual(r.ok, true);
});

test('年份不当作金额：2026 年不会误报', () => {
  const r = verify.check('按 2026 年深圳口径，首月到手 20652.59 元。', { args, result: salary });
  assert.strictEqual(r.ok, true);
});

test('编造的金额会被抓（结果里没有 88888）', () => {
  const r = verify.check('首月到手 20652.59，另外公司补贴 88888 元。', { args, result: salary });
  assert.strictEqual(r.ok, false);
});

test('没有工具结果时跳过核对，不误判', () => {
  const r = verify.check('随便说说 12345 元。', { args, result: null });
  assert.strictEqual(r.ok, true);
  assert.ok(/跳过/.test(r.skipped));
});

test('修正提示里带关键金额，方便模型直接改', () => {
  const r = verify.check('首月 1 元。', { args, result: salary });
  const hint = verify.hintText(r.mismatches, salary);
  assert.ok(/数字核对未通过/.test(hint));
  assert.ok(/20652/.test(hint), '要把真实金额告诉模型');
  assert.ok(hint.length < 300, '提示要短，别把上下文撑爆');
});

test('amountsIn：千分位/万/货币符号都能解析', () => {
  const list = verify.amountsIn('¥20,652.59 与 2.07万 与 19319.35元');
  const vals = list.map(x => x.value);
  assert.ok(vals.includes(20652.59));
  assert.ok(vals.includes(20700));
  assert.ok(vals.includes(19319.35));
});
