'use strict';
/**
 * 第一批扩城：广东 15 / 江苏 9 / 浙江 8 / 福建 7 写入 data/cities
 *
 * 数据分层，保证「哪些是官方、哪些是派生」一目了然：
 * - 社保养老/失业/工伤：省级通告（official，来自 province-policy）
 * - 医保/生育：市级医保局通告（official，来自采集结果）
 * - 公积金：市级公积金中心通告（official；缺下限/上限时按规则派生并标注）
 * - 各险种费率、最低工资、社平工资：同省已收录城市模板（derived）→ 整城 confidence=derived
 */
const fs = require('fs');
const path = require('path');
const registry = require('../data/city-registry.json');
const provincePolicy = require('../data/province-policy.json');
const BATCH_FILE = process.argv[2] || path.join(__dirname, 'data', 'city-batch-2026.json');
const batch = require(path.resolve(BATCH_FILE));
const store = require('../server/rag/cityStore.js');

const DIR = path.join(__dirname, '..', 'data', 'cities');
const CHECKED = batch.checkedAt || new Date().toISOString().slice(0, 10);

const short = n => String(n || '').replace(/(市|地区|自治州|盟)$/, '');
// engine 里省份写作「广东」，通告里写「广东省」，统一归一化后再配对
const normProv = s => String(s || '').replace(/(省|市|自治区|壮族|回族|维吾尔|特别行政区)/g, '');

function buildTemplates() {
  const tpl = {};
  for (const key of store.listKeys()) {
    const doc = store.get(key);
    const cur = store.currentAt(key);
    if (!cur || !doc.province) continue;
    const p = normProv(doc.province);
    const prev = tpl[p];
    const hfMin = cur.bases.housingFund.min;
    if (!prev) {
      tpl[p] = {
        rates: JSON.parse(JSON.stringify(cur.rates)),
        minWage: cur.minWage,
        avgWage: cur.avgWage,
        hfDefault: cur.hfDefault,
        hfMinMin: hfMin,
        sample: doc.name
      };
    } else if (hfMin < prev.hfMinMin) {
      prev.hfMinMin = hfMin;
    }
  }
  return tpl;
}

function main() {
  const tpl = buildTemplates();
  const provByName = {};
  for (const p of provincePolicy.provinces) provByName[normProv(p.name)] = p;

  const written = [];
  const skipped = [];

  for (const item of batch.cities) {
    const prov = provByName[normProv(item.prov)];
    let t = tpl[normProv(item.prov)];
    if (!prov) { skipped.push(item.c + '（缺省级口径）'); continue; }
    // 本省此前没有任何收录城市：用全国通用费率 + 省级上限/3 推导社平，并标注
    let templateNote = '';
    if (!t) {
      t = {
        rates: {
          pension: { personal: 0.08, employer: 0.16 },
          medical: { personal: 0.02, employer: 0.065 },
          unemployment: { personal: 0.003, employer: 0.007 },
          injury: { personal: 0, employer: 0.002 },
          maternity: { personal: 0, employer: 0.005 }
        },
        minWage: null,
        avgWage: Math.round(prov.max / 3),
        hfDefault: 0.12,
        hfMinMin: null,
        sample: '全国通用模板'
      };
      templateNote = '本省此前无收录城市：费率取全国通用模板，社平工资按省级上限/3 推导（派生）';
    }

    const row = registry.cities.find(c => short(c.name) === short(item.c))
      || registry.cities.find(c => short(c.name).startsWith(item.c));
    if (!row) { skipped.push(item.c + '（不在 registry）'); continue; }
    if (row.status === 'official') { skipped.push(item.c + '（已收录，不覆盖）'); continue; }

    const notes = {};
    // 医保：采集值做合理性检查（下限 1500~15000、上限不超过 7 万），异常视为未取到
    const sane = (v, lo, hi) => typeof v === 'number' && v >= lo && v <= hi;
    let medMin = sane(item.m[0], 1500, 15000) ? item.m[0] : null;
    let medMax = sane(item.m[1], 3000, 70000) ? item.m[1] : null;
    if (medMin == null) {
      medMin = prov.min;
      medMax = prov.max;
      notes.medical = '医保通告未取到或数值异常，暂按省级社保基数（派生）';
    } else if (medMax == null || medMax < medMin) {
      medMax = prov.max;
      notes.medicalMax = '医保上限未取到，暂按省级社保上限（派生）';
    }

    let hfMin = item.h[0];
    let hfMax = item.h[1];
    if (hfMin == null) {
      hfMin = t.hfMinMin != null ? t.hfMinMin : Math.round(prov.min * 0.45);
      notes.housingFundMin = '通告未给下限，取 ' + hfMin + ' 元（派生）';
    }
    if (hfMax == null) {
      hfMax = medMax;
      notes.housingFundMax = '通告未给上限，暂取医保上限 ' + hfMax + ' 元（派生，公积金上限通常与社保接近）';
    }
    if (templateNote) notes.template = templateNote;

    const doc = {
      cityKey: row.cityKey,
      name: row.name,
      province: item.prov,
      tier: 'C',
      schemaVersion: store.SCHEMA_VERSION,
      history: [{
        year: 2026,
        effectiveFrom: item.e || '2026-01-01',
        effectiveApprox: !item.e,
        publishedAt: null,
        bases: {
          pension: { min: prov.min, max: prov.max },
          unemployment: { min: prov.min, max: prov.max },
          injury: { min: prov.min, max: null },
          maternity: { min: medMin, max: medMax },
          medical: { min: medMin, max: medMax },
          housingFund: { min: hfMin, max: hfMax }
        },
        rates: t.rates,
        hfDefault: t.hfDefault,
        minWage: t.minWage != null ? t.minWage : hfMin,
        avgWage: t.avgWage,
        sources: [
          { scope: 'social', publisher: prov.publisher, url: prov.url, retrievedAt: CHECKED, note: '省级养老/失业/工伤基数' },
          { scope: 'medical', publisher: item.c + '市医保局', url: item.mu || '', retrievedAt: CHECKED, note: '市级医保基数' },
          { scope: 'housingFund', publisher: item.c + '市公积金中心', url: item.hu || '', retrievedAt: CHECKED, note: '市级公积金基数与比例' }
        ],
        derivedFields: ['rates', 'minWage', 'avgWage', 'tier'],
        derivedFrom: t.sample,
        fieldNotes: notes,
        confidence: 'derived',
        approvedBy: null
      }]
    };

    fs.writeFileSync(path.join(DIR, row.cityKey + '.json'), JSON.stringify(doc, null, 2) + '\n');
    written.push(`${item.c}(${row.cityKey}) 社保${prov.min}-${prov.max} 医保${medMin}-${medMax} 公积金${hfMin}-${hfMax}`);
  }

  console.log(`[seed-cities] 写入 ${written.length} 城`);
  for (const w of written) console.log('  ✓ ' + w);
  if (skipped.length) console.log('  跳过：' + skipped.join('、'));
}

main();
