'use strict';
/**
 * 把 scripts/data/province-batch-*.json 合并进 data/province-policy.json
 *
 * 幂等：已存在的省 code 直接跳过，不覆盖人工核对过的条目。
 * 校验：区间合法性、上下限量级、URL 必须是 http(s)、省份名必须出现在城市清单里。
 * null 的省（省级未公布上下限）不入库，继续留在采集队列。
 */
const fs = require('fs');
const path = require('path');

const BATCH = process.argv[2] || path.join(__dirname, 'data', 'province-batch-2026.json');
const TARGET = path.join(__dirname, '..', 'data', 'province-policy.json');
const REGISTRY = path.join(__dirname, '..', 'data', 'city-registry.json');

const batch = JSON.parse(fs.readFileSync(path.resolve(BATCH), 'utf8'));
const doc = JSON.parse(fs.readFileSync(TARGET, 'utf8'));
const registry = JSON.parse(fs.readFileSync(REGISTRY, 'utf8'));

const provNames = new Set(registry.cities.map(c => c.province).filter(Boolean));
const existing = new Set(doc.provinces.map(p => p.code));
const errors = [];
const added = [];
const skipped = [];

for (const p of batch.provinces || []) {
  const tag = p.province + '(' + p.code + ')';
  if (p.min == null || p.max == null) { skipped.push(tag + ' 省级未公布上下限'); continue; }
  if (existing.has(p.code)) { skipped.push(tag + ' 已存在'); continue; }
  if (!provNames.has(p.province)) errors.push(tag + ' 省份名对不上城市清单');
  if (!(Number(p.min) > 1000)) errors.push(tag + ` min=${p.min} 量级不合理`);
  if (!(Number(p.max) > Number(p.min))) errors.push(tag + ` 区间倒挂 min=${p.min} max=${p.max}`);
  if (Number(p.max) > 70000) errors.push(tag + ` max=${p.max} 量级不合理`);
  if (!/^https?:\/\//.test(String(p.url || ''))) errors.push(tag + ' 缺少可追溯 URL');

  doc.provinces.push({
    code: p.code,
    name: p.province,
    min: p.min,
    max: p.max,
    effectiveFrom: p.effectiveFrom || ((p.year || 2026) + '-01-01'),
    effectiveApprox: !p.effectiveFrom,
    url: p.url,
    publisher: p.publisher || '',
    year: p.year || 2026,
    fallback: !!p.fallback,
    confidence: p.confidence || (p.fallback ? 'derived' : 'official'),
    ...(p.note ? { note: p.note } : {})
  });
  existing.add(p.code);
  added.push(tag + ` ${p.min}-${p.max}`);
}

if (errors.length) {
  console.error('[merge-province] 校验失败，未写入：');
  for (const e of errors) console.error('  ✖ ' + e);
  process.exit(1);
}

doc.provinces.sort((a, b) => String(a.code).localeCompare(String(b.code)));
doc.checkedAt = batch.checkedAt || doc.checkedAt;
fs.writeFileSync(TARGET, JSON.stringify(doc, null, 2) + '\n');

console.log(`[merge-province] 新增 ${added.length} 省，跳过 ${skipped.length}，当前共 ${doc.provinces.length} 省`);
for (const a of added) console.log('  ✓ ' + a);
for (const s of skipped) console.log('  - ' + s);
