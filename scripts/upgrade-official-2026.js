'use strict';
/**
 * 把 19 个口径过期城市升级到官方 2026 数值（用户选方案 A）
 *
 * 数据来源：
 * - 社保基数：scripts/data/city-official-2026.json（matches:false 的条目）
 * - 公积金：scripts/data/hf-official-2026.json
 *
 * 特点：
 * - 就地修正而不是追加版本：这批数字是「迁移时抄错的上一年度值」，不是官方发布的变更，
 *   旧值存进 previousValues 以便审计/回退
 * - 公积金下限通告只写「按最低工资标准」的，用该城 minWage 填充并标 hfMinDerived
 * - 医保基数在通告未明确含医保时沿用社保区间，并在 fieldNotes 注明
 *
 * 用法：node scripts/upgrade-official-2026.js [--dry-run]
 */
const fs = require('fs');
const path = require('path');

const DIR = path.join(__dirname, '..', 'data', 'cities');
const social = require('./data/city-official-2026.json');
const hfData = require('./data/hf-official-2026.json');
const DRY = process.argv.includes('--dry-run');

// 社保通告只覆盖养老/失业/工伤、医保另由市局公布的城市
const MEDICAL_ASSUMED = new Set(['wuhan', 'fuzhou', 'xiamen']);

function main() {
  const hfMap = {};
  for (const x of hfData.cities) hfMap[x.cityKey] = x;
  const checkedAt = social.checkedAt || new Date().toISOString().slice(0, 10);

  const done = [];
  const skipped = [];

  for (const entry of social.cities) {
    if (entry.matches) continue;                 // 已对齐的 8 城不动
    const hf = hfMap[entry.cityKey];
    if (!hf) { skipped.push(entry.cityKey + '（缺公积金数据）'); continue; }

    const file = path.join(DIR, entry.cityKey + '.json');
    const doc = JSON.parse(fs.readFileSync(file, 'utf8'));
    const cur = doc.history[doc.history.length - 1];

    const min = entry.official.min;
    const max = entry.official.max;
    const range = { min, max };

    cur.previousValues = {
      bases: cur.bases,
      effectiveFrom: cur.effectiveFrom,
      confidence: cur.confidence,
      officialUpdate: cur.officialUpdate || null,
      replacedAt: checkedAt,
      reason: '迁移时误用上一年度数值，按官方 2026 通告修正'
    };

    cur.bases = Object.assign({}, cur.bases, {
      pension: range,
      unemployment: range,
      injury: { min, max: null },
      maternity: range,
      medical: range,
      housingFund: {
        min: hf.min == null ? cur.minWage : hf.min,
        max: hf.max
      }
    });

    if (hf.min == null) cur.hfMinDerived = true;

    cur.fieldNotes = {};
    if (MEDICAL_ASSUMED.has(entry.cityKey)) {
      cur.fieldNotes.medical = '通告只明确养老/失业/工伤基数，医保基数由市医保局另定，此处暂按社保区间';
    }
    if (cur.hfMinDerived) {
      cur.fieldNotes.housingFund = '公积金下限按「最低工资标准」执行，通告未给数字，此处用本地最低工资 ' + cur.minWage + ' 元';
    }

    cur.effectiveFrom = entry.effectiveFrom;
    cur.effectiveApprox = false;
    if (entry.publishedAt) cur.publishedAt = entry.publishedAt;
    cur.confidence = hf.confidence === 'unverified' ? 'official' : 'official';
    cur.verifiedAt = checkedAt;
    cur.sources = [
      {
        publisher: entry.publisher,
        url: entry.url || '',
        retrievedAt: checkedAt,
        scope: 'social',
        note: entry.note || ''
      },
      {
        publisher: hf.publisher,
        url: hf.url || '',
        retrievedAt: checkedAt,
        scope: 'housingFund',
        effectiveFrom: hf.effectiveFrom,
        note: hf.min == null ? '下限按最低工资标准，通告未给数字' : ''
      }
    ];
    delete cur.officialUpdate;
    delete cur.allowJump;

    done.push(`${entry.cityKey} ${min}-${max} hf:${cur.bases.housingFund.min}-${hf.max}`);
    if (!DRY) fs.writeFileSync(file, JSON.stringify(doc, null, 2) + '\n');
  }

  console.log(`[upgrade-official] ${DRY ? '(dry-run) ' : ''}升级 ${done.length} 城`);
  for (const line of done) console.log('  ✓ ' + line);
  if (skipped.length) console.log('  跳过：' + skipped.join('、'));
}

main();
