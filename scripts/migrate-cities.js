'use strict';
/**
 * 一次性迁移：把 vendor/xinsitong/engine.js 的 CITIES 导出成 data/cities/<cityKey>.json
 * 之后真源是 data/cities，engine 只负责计算；两者漂移由 validate-cities.js 兜底。
 *
 * 用法：
 *   node scripts/migrate-cities.js           已存在的城市跳过
 *   node scripts/migrate-cities.js --force   覆盖重写
 */
const fs = require('fs');
const path = require('path');
const engine = require('../vendor/xinsitong/engine.js');

const OUT_DIR = path.join(__dirname, '..', 'data', 'cities');
const SCHEMA_VERSION = 1;
const FORCE = process.argv.includes('--force');

const versionText = String(engine.PARAM_VERSION || '2026 年度口径');
const year = Number((/(\d{4})\s*年度/.exec(versionText) || [])[1]) || new Date().getFullYear();
const checkedAt = (/(\d{4}-\d{2}-\d{2})/.exec(versionText) || [])[1] || new Date().toISOString().slice(0, 10);

const TIER_CONFIDENCE = { A: 'official', B: 'derived', C: 'derived' };

function range(rate, city, fallbackMin, fallbackMax) {
  const min = rate && rate.minBase != null ? rate.minBase : fallbackMin;
  const max = rate && rate.maxBase != null ? rate.maxBase : fallbackMax;
  return { min, max: max === Infinity ? null : max }; // JSON 不能存 Infinity，null = 不设上限
}

function toDoc(cityKey) {
  const c = engine.CITIES[cityKey];
  const rates = c.rates || {};
  const bases = {
    pension: range(rates.pension, c, c.minBase, c.maxBase),
    medical: range(rates.medical, c, c.minBase, c.maxBase),
    unemployment: range(rates.unemployment, c, c.minBase, c.maxBase),
    injury: range(rates.injury, c, c.minBase, c.maxBase),
    maternity: range(rates.maternity, c, c.minBase, c.maxBase),
    housingFund: range(null, c, c.hfMinBase == null ? c.minBase : c.hfMinBase, c.hfMaxBase == null ? c.maxBase : c.hfMaxBase)
  };
  const onlyRates = {};
  for (const [item, rate] of Object.entries(rates)) {
    onlyRates[item] = { personal: rate.personal, employer: rate.employer };
  }

  return {
    cityKey,
    name: c.name,
    province: c.province,
    tier: c.tier,
    schemaVersion: SCHEMA_VERSION,
    history: [
      {
        year,
        // 各城执行日不同，迁移阶段先用年初近似，标 effectiveApprox 提醒后续按城校正
        effectiveFrom: `${year}-01-01`,
        effectiveApprox: true,
        publishedAt: checkedAt,
        bases,
        rates: onlyRates,
        hfDefault: c.hfDefault,
        minWage: c.minWage,
        avgWage: c.avgWage,
        sources: [
          {
            publisher: 'vendor/xinsitong/engine.js',
            url: '',
            retrievedAt: checkedAt,
            note: versionText + '，逐城核对官方通告；原始 URL 待补'
          }
        ],
        confidence: TIER_CONFIDENCE[c.tier] || 'derived',
        approvedBy: null,
        approvedAt: null
      }
    ]
  };
}

function main() {
  if (!fs.existsSync(OUT_DIR)) fs.mkdirSync(OUT_DIR, { recursive: true });
  let written = 0;
  let skipped = 0;
  for (const cityKey of Object.keys(engine.CITIES).sort()) {
    const file = path.join(OUT_DIR, cityKey + '.json');
    if (fs.existsSync(file) && !FORCE) {
      skipped++;
      continue;
    }
    fs.writeFileSync(file, JSON.stringify(toDoc(cityKey), null, 2) + '\n');
    written++;
  }
  console.log(`[migrate-cities] 写入 ${written} 个，跳过 ${skipped} 个，目录 ${path.relative(process.cwd(), OUT_DIR)}`);
  console.log(`[migrate-cities] 口径版本：${versionText}（year=${year}，核对于 ${checkedAt}）`);
  if (skipped) console.log('[migrate-cities] 已存在的城市不会被覆盖，需要重写请加 --force');
}

main();
