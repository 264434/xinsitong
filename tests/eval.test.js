/**
 * 评测集自检：基线比对逻辑与用例完整性
 * 目的：保证「闸门」本身没坏——漂移要能抓到，用例要覆盖主要工具
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');

const evalMod = require('../scripts/eval.js');

test('numbers：只抽数值，排序稳定，与字段命名无关', () => {
  const a = evalMod.numbers({ b: 2, a: { c: [1.006, 3] }, s: '不算' });
  const b = evalMod.numbers({ x: { y: [1.01, 3] }, z: 2 });
  assert.deepStrictEqual(a, [1.01, 2, 3]);
  assert.deepStrictEqual(a, b, '结构不同但数值相同 → 视为等价');
  assert.deepStrictEqual(evalMod.numbers(null), []);
});

test('compare：数值漂移会被抓到', () => {
  assert.strictEqual(evalMod.compare([1, 2, 3], [1, 2, 3]).ok, true);
  const r = evalMod.compare([1, 2, 3], [1, 2, 3.5]);
  assert.strictEqual(r.ok, false);
  assert.ok(/漂移/.test(r.reason));
});

test('compare：容差内的分位误差不算漂移', () => {
  assert.strictEqual(evalMod.compare([100], [100.01]).ok, true);
  assert.strictEqual(evalMod.compare([100], [100.5]).ok, false);
});

test('compare：数值个数变化视为结构变更', () => {
  const r = evalMod.compare([1, 2], [1, 2, 3]);
  assert.strictEqual(r.ok, false);
  assert.ok(/个数/.test(r.reason));
});

test('compare：没有基线时明确报错，不静默通过', () => {
  assert.strictEqual(evalMod.compare(null, [1]).ok, false);
  assert.strictEqual(evalMod.compare([], [1]).ok, false);
});

test('用例集：24 条、id 唯一、按 kind 校验字段完整', () => {
  const data = JSON.parse(fs.readFileSync(evalMod.CASES_FILE, 'utf8'));
  const cases = data.cases;
  assert.strictEqual(cases.length, 24);
  const ids = cases.map(c => c.id);
  assert.strictEqual(new Set(ids).size, ids.length, 'id 不能重复');
  const kinds = cases.map(c => c.kind || 'single');
  assert.strictEqual(kinds.filter(k => k === 'multi').length, 2, '多轮用例应 ≥2 条');
  assert.strictEqual(kinds.filter(k => k === 'bad').length, 2, '错误路径用例应 ≥2 条');
  for (const c of cases) {
    assert.ok(c.q || (Array.isArray(c.turns) && c.turns.length >= 2), c.id + ' 缺问题');
    if ((c.kind || 'single') === 'bad') {
      assert.ok(c.mustErrorTool, c.id + ' 错误路径用例要声明哪个工具不许算出正常结果');
      assert.ok(c.badArgs, c.id + ' 错误路径用例要带非法参数（供单测直调工具）');
      continue;
    }
    assert.ok(c.tool, c.id + ' 缺工具名');
    assert.ok(c.args && Object.keys(c.args).length, c.id + ' 缺期望参数');
    assert.ok(Array.isArray(c.baseline) && c.baseline.length > 0, c.id + ' 缺基线（跑 --update）');
  }
  const toolSet = new Set(cases.map(c => c.tool));
  for (const t of ['calcSalary', 'calcProbation', 'calcBonus', 'calcOvertime', 'calcSeverance']) {
    assert.ok(toolSet.has(t), '评测集应覆盖 ' + t);
  }
});

test('用例集：多轮用例的第二轮历史拼接正确', () => {
  const data = JSON.parse(fs.readFileSync(evalMod.CASES_FILE, 'utf8'));
  const multi = data.cases.find(c => c.kind === 'multi');
  const msgs = evalMod.buildMultiMessages(multi.turns, '深圳还是上海？');
  assert.strictEqual(msgs.length, 3);
  assert.deepStrictEqual(msgs.map(m => m.role), ['user', 'assistant', 'user']);
  assert.strictEqual(msgs[0].content, multi.turns[0]);
  assert.strictEqual(msgs[1].content, '深圳还是上海？');
  assert.strictEqual(msgs[2].content, multi.turns[1]);
  // 第一轮没给正文时也要有占位，避免 assistant 空消息被上游拒绝
  assert.ok(evalMod.buildMultiMessages(multi.turns, '').at(1).content.length > 0);
});

test('用例集：非错误路径的每条都能被工具算出来（无报错）', () => {
  const data = JSON.parse(fs.readFileSync(evalMod.CASES_FILE, 'utf8'));
  for (const c of data.cases) {
    if ((c.kind || 'single') === 'bad') {
      // 错误路径：工具层必须拒绝，而不是算出正常结果
      const r = evalMod.runTool({ tool: c.mustErrorTool, args: c.badArgs });
      assert.strictEqual(r.ok, false, c.id + ' 非法输入不应算出正常结果');
      continue;
    }
    const r = evalMod.runTool(c);
    assert.ok(r.ok, c.id + ' 运行失败：' + r.reason);
    assert.strictEqual(evalMod.compare(c.baseline, evalMod.numbers(r.result)).ok, true, c.id + ' 与基线不一致');
  }
});
