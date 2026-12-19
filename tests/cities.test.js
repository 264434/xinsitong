/**
 * 城市参数真源（data/cities）与校验闸门
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const store = require('../server/rag/cityStore.js');
const { validateDoc, validateAll } = require('../scripts/validate-cities.js');
const engine = require('../vendor/xinsitong/engine.js');

const SCHEMA = store.SCHEMA_VERSION;

function clone(o) {
  return JSON.parse(JSON.stringify(o));
}

function baseDoc(over) {
  const doc = {
    cityKey: 'demo',
    name: '示例市',
    province: '示例省',
    tier: 'A',
    schemaVersion: SCHEMA,
    history: [
      {
        year: 2026,
        effectiveFrom: '2026-01-01',
        bases: {
          pension: { min: 5000, max: 25000 },
          medical: { min: 6000, max: 30000 },
          unemployment: { min: 2700, max: 40000 },
          injury: { min: 5000, max: null },
          maternity: { min: 6000, max: 30000 },
          housingFund: { min: 2500, max: 40000 }
        },
        rates: {
          pension: { personal: 0.08, employer: 0.16 },
          medical: { personal: 0.02, employer: 0.06 },
          unemployment: { personal: 0.002, employer: 0.008 },
          injury: { personal: 0, employer: 0.002 },
          maternity: { personal: 0, employer: 0.005 }
        },
        hfDefault: 0.05,
        minWage: 2700,
        avgWage: 12000,
        sources: [{ publisher: 'demo', url: 'https://example.gov.cn/a', retrievedAt: '2026-01-01' }],
        confidence: 'official',
        approvedBy: 'tester',
        approvedAt: '2026-01-02'
      }
    ]
  };
  return Object.assign(doc, over || {});
}

test('27 城已全部对齐官方口径，stale 清零', () => {
  const shenzhen = store.currentAt('shenzhen');
  assert.strictEqual(shenzhen.effectiveFrom, '2026-07-01');
  assert.strictEqual(shenzhen.effectiveApprox, false);
  assert.strictEqual(shenzhen.confidence, 'official');
  assert.ok(/^https:\/\//.test(shenzhen.sources[0].url), '必须有官方 URL');

  const tianjin = store.currentAt('tianjin');
  assert.strictEqual(tianjin.confidence, 'official');
  assert.strictEqual(tianjin.bases.pension.min, 5180, '社保下限应升级为官方值');
  assert.strictEqual(tianjin.bases.pension.max, 25902);
  assert.strictEqual(tianjin.bases.housingFund.max, 28917);
  assert.strictEqual(tianjin.effectiveFrom, '2026-09-01');
  assert.ok(tianjin.sources.some(s => s.scope === 'housingFund' && s.url.includes('gk.tj.gov.cn')));
  assert.ok(tianjin.previousValues && tianjin.previousValues.bases.pension.min === 4722, '旧值须留档');

  const summary = validateAll();
  assert.strictEqual(summary.errors, 0);
  assert.strictEqual(summary.staleCities.length, 0, summary.staleCities.join(','));
});

test('engine 已消费真源：19 城计算用官方值，不再用旧值', () => {
  const sync = require('../server/rag/engineSync.js');
  sync.apply();
  assert.strictEqual(engine.CITIES.tianjin.minBase, 5180);
  assert.strictEqual(engine.CITIES.hangzhou.minBase, 5122);
  assert.strictEqual(engine.CITIES.chengdu.maxBase, 23493);
  // 已对齐的 8 城保持不变
  assert.strictEqual(engine.CITIES.shenzhen.minBase, 5521);
});

test('参数卡不再出现「未升级」警告（天津/北京都为官方口径）', () => {
  const card = require('../server/rag/paramsIndex.js').cardText('tianjin');
  assert.ok(!card.includes('尚未升级'), card);
  assert.ok(card.includes('5180'), card);
  const bj = require('../server/rag/paramsIndex.js').cardText('beijing');
  assert.ok(!bj.includes('尚未升级'));
});


test('27 城真源齐全，全部通过校验（0 错误）', () => {
  const keys = store.listKeys();
  assert.strictEqual(keys.length, Object.keys(engine.CITIES).length);
  const summary = validateAll();
  assert.strictEqual(summary.errors, 0, JSON.stringify(summary.results.filter(r => r.errors.length), null, 2));
  assert.strictEqual(summary.cities, keys.length);
});

test('真源与 engine 口径一致（深圳抽样）', () => {
  const cur = store.currentAt('shenzhen');
  assert.ok(cur);
  assert.strictEqual(cur.bases.pension.min, engine.CITIES.shenzhen.minBase);
  assert.strictEqual(cur.bases.housingFund.min, engine.CITIES.shenzhen.hfMinBase);
  assert.strictEqual(cur.bases.injury.max, null); // Infinity 落库为 null
});

test('按业务日期取当时口径：多版本取生效中最新一条', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cities-'));
  const doc = baseDoc();
  const v2 = clone(doc.history[0]);
  v2.year = 2027;
  v2.effectiveFrom = '2027-07-01';
  v2.bases.pension = { min: 5400, max: 27000 };
  doc.history.push(v2);
  fs.writeFileSync(path.join(dir, 'demo.json'), JSON.stringify(doc));

  const loaded = store.loadDir(dir).demo;
  assert.strictEqual(store.pickAt(loaded, '2026-12-31').bases.pension.min, 5000);
  assert.strictEqual(store.pickAt(loaded, '2027-08-01').bases.pension.min, 5400);
  assert.strictEqual(store.pickAt(loaded, '2025-12-31'), null, '早于第一版应返回空，由调用方降级');

  fs.rmSync(dir, { recursive: true, force: true });
});

test('区间倒挂 / 比例越界 / 最低工资高于社保下限：都判 error', () => {
  const doc = baseDoc();
  doc.history[0].bases.pension = { min: 9000, max: 8000 };
  doc.history[0].hfDefault = 0.3;
  doc.history[0].minWage = 9999;
  const r = validateDoc(doc);
  assert.ok(r.errors.some(e => e.includes('区间倒挂')), JSON.stringify(r.errors));
  assert.ok(r.errors.some(e => e.includes('hfDefault')));
  assert.ok(r.errors.some(e => e.includes('最低工资')));
});

test('同比波动 >30% 默认拦截，显式 allowJump 才放行', () => {
  const doc = baseDoc();
  const v2 = clone(doc.history[0]);
  v2.year = 2027;
  v2.effectiveFrom = '2027-01-01';
  v2.bases.pension = { min: 8000, max: 25000 }; // min +60%
  doc.history.push(v2);

  const blocked = validateDoc(doc);
  assert.ok(blocked.errors.some(e => e.includes('同比变动')), JSON.stringify(blocked.errors));

  doc.history[1].allowJump = true;
  const passed = validateDoc(doc);
  assert.ok(!passed.errors.some(e => e.includes('同比变动')));
});

test('缺 sources / 版本时间未递增：判 error', () => {
  const doc = baseDoc();
  doc.history[0].sources = [];
  const v2 = clone(doc.history[0]);
  v2.year = 2027;
  v2.effectiveFrom = '2025-01-01';
  doc.history.push(v2);
  const r = validateDoc(doc);
  assert.ok(r.errors.some(e => e.includes('sources')));
  assert.ok(r.errors.some(e => e.includes('未严格递增')));
});

test('与 engine 漂移会被抓出来', () => {
  const doc = baseDoc({ cityKey: 'shenzhen', name: '深圳', province: '广东', tier: 'A' });
  // 故意把社保下限改成 engine 里没有的值
  doc.history[0].bases.pension = { min: 5000, max: 27603 };
  doc.history[0].hfDefault = engine.CITIES.shenzhen.hfDefault;
  doc.history[0].minWage = engine.CITIES.shenzhen.minWage;
  doc.history[0].avgWage = engine.CITIES.shenzhen.avgWage;
  const r = validateDoc(doc);
  assert.ok(r.errors.some(e => e.includes('engine 口径不一致')), JSON.stringify(r.errors));

  // 跳过对比就不该报
  const skip = validateDoc(doc, { compareEngine: false });
  assert.ok(!skip.errors.some(e => e.includes('engine 口径不一致')));
});
