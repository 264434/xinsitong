/**
 * 上下文工程单测：预算估算 / 工具投影 / 按轮裁剪
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert');
const context = require('../server/context.js');

test('estTokens：中文按字、ASCII 按 4 字符', () => {
  assert.strictEqual(context.estTokens('杭州'), 2);
  assert.strictEqual(context.estTokens('abcd'), 1);
  assert.strictEqual(context.estTokens(''), 0);
  assert.ok(context.estTokens('杭州 abcd') >= 3);
});

test('projectTool(calcSalary)：丢掉雇主明细，保留结论与风险标题', () => {
  const full = {
    paramVersion: '2026 年度口径',
    city: '杭州',
    personal: { pension: 1760, medical: 440, unemployment: 110, housingFund: 2640 },
    employer: { pension: 3080, medical: 2090, unemployment: 110, injury: 44, maternity: 0, housingFund: 2640 },
    personalTotal: 4950,
    employerTotal: 7964,
    summary: { firstMonthNet: 16688.5, yearNet: 192600 },
    risks: [{ level: 'info', ruleId: 'tax-law-6', title: '未填写专项附加扣除', detail: '很长的解释'.repeat(20) }]
  };
  const out = context.projectTool('calcSalary', full);
  assert.strictEqual(out.city, '杭州');
  assert.ok(out.summary.firstMonthNet);
  assert.ok(out.personal);
  assert.strictEqual(out.employer, undefined);
  assert.strictEqual(out.risks[0].detail, undefined);
  assert.ok(JSON.stringify(out).length < JSON.stringify(full).length);
});

test('projectTool(lookupRule)：最多 2 条，正文截断 200 字', () => {
  const hit = { ruleId: 'a', name: '法', clause: '第六条', excerpt: '长'.repeat(500), effective: '2019-01-01' };
  const out = context.projectTool('lookupRule', { hits: [hit, hit, hit] });
  assert.strictEqual(out.hits.length, 2);
  assert.strictEqual(out.hits[0].excerpt.length, 200);
});

test('projectTool 对未知工具：超预算走卸载而不是直接丢信息', () => {
  const big = { rows: 'x'.repeat(8000) };
  const out = context.projectTool('unknownTool', big);
  assert.strictEqual(out.offloaded, true);
  assert.ok(/^of_[a-f0-9]{16}$/.test(out.id), '给出可回读的 id');
  assert.ok(out.preview.length > 0, '留预览');
  assert.ok(out.chars > 8000);
});

test('assemble：只保留最近 maxTurns 轮，且不拆散 tool_call 对', () => {
  const messages = [];
  for (let i = 0; i < 8; i++) {
    messages.push({ role: 'user', content: 'u' + i });
    messages.push({ role: 'assistant', content: 'a' + i, tool_calls: [{ id: 'c' + i }] });
    messages.push({ role: 'tool', tool_call_id: 'c' + i, content: '{"ok":1}' });
  }
  const out = context.assemble({ system: 'SYS', messages, maxTurns: 3 });
  assert.strictEqual(out[0].role, 'system');
  assert.strictEqual(out[0].content, 'SYS');
  const users = out.filter(m => m.role === 'user').map(m => m.content);
  assert.deepStrictEqual(users, ['u5', 'u6', 'u7']);
  // 每个 assistant 的 tool_calls 都必须有对应 tool 结果
  for (const m of out) {
    if (m.role === 'assistant' && m.tool_calls) {
      const ids = m.tool_calls.map(t => t.id);
      assert.ok(out.some(x => x.role === 'tool' && ids.includes(x.tool_call_id)));
    }
  }
});

test('assemble：超预算时从最旧一轮开始丢', () => {
  const messages = [];
  for (let i = 0; i < 4; i++) {
    messages.push({ role: 'user', content: '长内容'.repeat(300) + i });
    messages.push({ role: 'assistant', content: '答' .repeat(300) + i });
  }
  const out = context.assemble({ system: 'SYS', messages, maxTurns: 4, windowBudget: 400 });
  const users = out.filter(m => m.role === 'user');
  assert.ok(users.length < 4, '应该丢掉部分旧轮次');
  assert.ok(users.length >= 1, '至少保留一轮');
});

test('assemble：dynamic 追加在 system 尾部', () => {
  const out = context.assemble({ system: 'SYS', dynamic: '【已确定参数】城市=杭州', messages: [{ role: 'user', content: 'hi' }] });
  assert.strictEqual(out[0].content, 'SYS\n\n【已确定参数】城市=杭州');
});
