'use strict';
const test = require('node:test');
const assert = require('node:assert');
const probe = require('../scripts/sync/probe.js');
const diff = require('../scripts/sync/diff.js');
const publish = require('../scripts/sync/publish.js');
const extract = require('../scripts/sync/extract.js');
const status = require('../server/rag/knowledgeStatus.js');

test('规范化：标签/脚本/空白差异不影响指纹', () => {
  const a = '<html><body><p>深圳 社保 基数 5521</p></body></html>';
  const b = `<div class="x"><style>.a{}</style><script>1</script>
    <span>深圳  社保 基数 5521</span></div>`;
  assert.strictEqual(probe.fingerprint(probe.numericLines(probe.normalize(a)).join('|')),
    probe.fingerprint(probe.numericLines(probe.normalize(b)).join('|')));
});

test('数字段落抽取：只留带数字的句子，导航变化不触发', () => {
  const text = probe.normalize('<p>首页 新闻中心 政务公开</p><p>缴费基数下限为 5521 元。</p><p>政策解读</p>');
  const lines = probe.numericLines(text);
  assert.strictEqual(lines.length, 1);
  assert.ok(lines[0].includes('5521'));
});

test('diffState：首次视为变化，第二次同 hash 视为未变', () => {
  const state = {};
  const d1 = diff.diffState(state, 'shenzhen', 'h1', new Date('2026-12-13T00:00:00Z'));
  assert.strictEqual(d1.changed, true);
  assert.strictEqual(d1.next.lastStatus, 'changed');
  const d2 = diff.diffState({ shenzhen: d1.next }, 'shenzhen', 'h1', new Date('2026-12-14T00:00:00Z'));
  assert.strictEqual(d2.changed, false);
  assert.strictEqual(d2.next.lastStatus, 'unchanged');
  assert.strictEqual(d2.next.lastChangedAt, '2026-12-13');
});

test('调度：7-9 月按日、平峰 30 天，失败两日后 3 天重试', () => {
  const peak = diff.nextCheckAt(new Date('2026-08-01T00:00:00Z'));
  const flat = diff.nextCheckAt(new Date('2026-11-01T00:00:00Z'));
  assert.strictEqual(peak, '2026-08-02');
  assert.strictEqual(flat, '2026-12-01');
  const f1 = diff.markFail({}, 'x', 'HTTP 404', new Date('2026-12-13T00:00:00Z'));
  assert.strictEqual(f1.x.lastStatus, 'failed');
  const f2 = diff.markFail(f1, 'x', 'HTTP 404', new Date('2026-12-13T00:00:00Z'));
  assert.strictEqual(f2.x.nextCheckAt, '2026-12-16');
});

test('发布闸门：幅度 >30% 进待审，tier A 一律待审', () => {
  const doc = {
    cityKey: 't', name: '测试', tier: 'B',
    history: [{ year: 2026, effectiveFrom: '2026-01-01', bases: { pension: { min: 4000, max: 20000 } } }]
  };
  const small = publish.decide(doc, { bases: { pension: { min: 4100, max: 20500 } }, effectiveFrom: '2026-07-01' });
  assert.strictEqual(small.published, true);
  const jumpy = publish.decide(doc, { bases: { pension: { min: 6000, max: 20000 } }, effectiveFrom: '2026-07-01' });
  assert.strictEqual(jumpy.pending, true);
  assert.ok(jumpy.reasons.some(r => r.includes('50%')));
  const tierA = publish.decide(Object.assign({}, doc, { tier: 'A' }), { bases: { pension: { min: 4000, max: 20000 } }, effectiveFrom: '2026-07-01' });
  assert.strictEqual(tierA.pending, true);
});

test('抽取降级：没有 ask 或输入为空时返回 null，不阻塞管道', async () => {
  assert.strictEqual(await extract.extract({ changedText: '下限 5521' }), null);
  assert.strictEqual(await extract.extract({ ask: async () => '{"bases":{}}', changedText: '' }), null);
  const ok = await extract.extract({
    cityName: '深圳', current: { bases: { pension: { min: 5521, max: 27603 } } },
    changedText: '自2026年7月1日起下限调整为5680元',
    ask: async () => '好的：{"effectiveFrom":"2026-07-01","bases":{"pension":{"min":5680,"max":null}}}'
  });
  assert.strictEqual(ok.bases.pension.min, 5680);
});

test('knowledgeStatus：337 城全覆盖，能识别过期口径与派生字段', () => {
  const s = status.build();
  assert.strictEqual(s.registry.total, 337);
  assert.strictEqual(s.registry.covered, 337);
  assert.ok(s.stale.length <= 2, '只允许极少数城市口径陈旧，实际 ' + s.stale.length);
  for (const x of s.stale) assert.ok(x.ageDays > 400, 'stale 判定应为 400 天以上');
  assert.ok(s.derived.length > 0, '仍有费率/部分参数派生的城市');
  assert.ok(s.derived.length <= s.registry.total);
  const official = s.registry.total - s.derived.length;
  assert.ok(official >= 15, '至少 15 城参数完全来自官方，实际 ' + official);
  assert.ok(typeof s.sync.tracked === 'number');
});
