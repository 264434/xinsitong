/**
 * 口径治理闭环：待审变更合入真源（history + effectiveFrom）、队列清理、非法情况拒绝
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

// 隔离：城市真源与待审队列都放临时目录（不碰真实 data/）
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'harness-cities-'));
const CITIES = path.join(TMP, 'cities');
const REVIEW = path.join(TMP, 'pending-review.json');
process.env.CITIES_DIR = CITIES;
process.env.REVIEW_FILE = REVIEW;

function baseDoc() {
  return {
    cityKey: 'shenzhen',
    name: '深圳',
    tier: 'A',
    history: [{
      year: 2026,
      effectiveFrom: '2026-01-01',
      effectiveApprox: false,
      publishedAt: '2026-01-01',
      bases: { pension: { min: 5521, max: 37731 }, medical: { min: 5521, max: 37731 } },
      rates: { pension: { personal: 0.08, company: 0.16 } },
      hfDefault: 0.05,
      minWage: 2520,
      avgWage: 13730,
      sources: [{ publisher: 'demo', url: 'https://example.gov.cn/a', retrievedAt: '2026-01-01' }],
      confidence: 'official',
      approvedBy: '原确认人',
      approvedAt: '2026-01-02',
      derivedFields: [],
      fieldNotes: {}
    }]
  };
}

function reset() {
  fs.rmSync(CITIES, { recursive: true, force: true });
  fs.mkdirSync(CITIES, { recursive: true });
  fs.writeFileSync(path.join(CITIES, 'shenzhen.json'), JSON.stringify(baseDoc(), null, 2));
}

function writeReview(list) {
  fs.writeFileSync(REVIEW, JSON.stringify(list, null, 2));
}

const { approveKey } = require('../scripts/approve-city.js');

test('合入待审变更：history 多一条、写 effectiveFrom、confidence=official、队列清空', () => {
  reset();
  writeReview([{
    cityKey: 'shenzhen', name: '深圳', at: '2026-06-20', reasons: ['pension.min 变动 31%'], jump: 0.31,
    proposed: { effectiveFrom: '2026-07-01', bases: { pension: { min: 5600, max: 37731 } }, note: '人社厅公告' }
  }]);

  const r = approveKey('shenzhen', { approver: 'tester' });
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.historyBefore, 1);
  assert.strictEqual(r.historyAfter, 2);
  assert.strictEqual(r.effectiveFrom, '2026-07-01');
  assert.strictEqual(r.approvedBy, 'tester');
  assert.strictEqual(r.pendingLeft, 0);

  const doc = JSON.parse(fs.readFileSync(path.join(CITIES, 'shenzhen.json'), 'utf8'));
  const v = doc.history[0];
  assert.strictEqual(v.effectiveFrom, '2026-07-01');
  assert.strictEqual(v.confidence, 'official');
  assert.strictEqual(v.approvedBy, 'tester');
  assert.strictEqual(v.bases.pension.min, 5600);
  assert.strictEqual(v.bases.medical.min, 5521, '未涉及字段沿用上一版');
  assert.strictEqual(doc.history[1].bases.pension.min, 5521, '旧版本必须原样保留');
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(REVIEW, 'utf8')), []);
});

test('城市数量不变：合入不新增城市文件', () => {
  reset();
  const before = fs.readdirSync(CITIES).filter(f => f.endsWith('.json')).length;
  writeReview([{ cityKey: 'shenzhen', name: '深圳', at: '2026-06-20', reasons: [], jump: 0, proposed: { effectiveFrom: '2026-07-01', bases: { pension: { min: 5600, max: 37731 } } } }]);
  approveKey('shenzhen', { approver: 'tester' });
  const after = fs.readdirSync(CITIES).filter(f => f.endsWith('.json')).length;
  assert.strictEqual(after, before);
});

test('未在待审队列里的 key：拒绝并列出可审城市', () => {
  reset();
  writeReview([]);
  const r = approveKey('hangzhou', { approver: 'tester' });
  assert.strictEqual(r.code, 'NOT_PENDING');
  assert.ok(/待审队列里没有 hangzhou/.test(r.error));
});

test('待审条目缺 bases/effectiveFrom：拒绝合入，不动真源', () => {
  reset();
  const raw = JSON.stringify(baseDoc(), null, 2);
  writeReview([{ cityKey: 'shenzhen', name: '深圳', proposed: { note: '只有说明' } }]);
  const r = approveKey('shenzhen', { approver: 'tester' });
  assert.strictEqual(r.code, 'BAD_PENDING');
  assert.strictEqual(fs.readFileSync(path.join(CITIES, 'shenzhen.json'), 'utf8'), raw);
});

test('同城多条待审：只合入最新一条，其余保留', () => {
  reset();
  writeReview([
    { cityKey: 'shenzhen', name: '深圳', at: '2026-05-01', reasons: [], jump: 0, proposed: { effectiveFrom: '2026-05-01', bases: { pension: { min: 5400, max: 37731 } } } },
    { cityKey: 'shenzhen', name: '深圳', at: '2026-06-20', reasons: [], jump: 0, proposed: { effectiveFrom: '2026-07-01', bases: { pension: { min: 5600, max: 37731 } } } }
  ]);
  const r = approveKey('shenzhen', { approver: 'tester' });
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.effectiveFrom, '2026-07-01');
  assert.strictEqual(r.pendingLeft, 1);
  const left = JSON.parse(fs.readFileSync(REVIEW, 'utf8'));
  assert.strictEqual(left[0].proposed.effectiveFrom, '2026-05-01');
});
