'use strict';
/**
 * 把「逐城检索到的官方通告」写回 data/cities/<cityKey>.json
 *
 * 两种结果：
 * - matches: true  → 本地数值与官方 2026 口径一致：补 sources、校正 effectiveFrom、去掉 effectiveApprox
 * - matches: false → 官方已调整但本地仍是旧口径：标 confidence=stale，把官方值/执行日/链接放进 officialUpdate
 *                    （不改 bases，避免在没有核对医保/公积金的情况下偷偷换数字）
 *
 * 用法：node scripts/apply-city-sources.js [--dry-run]
 */
const fs = require('fs');
const path = require('path');

const DIR = path.join(__dirname, '..', 'data', 'cities');
const SRC = path.join(__dirname, 'data', 'city-official-2026.json');
const DRY = process.argv.includes('--dry-run');

function main() {
  const mapping = JSON.parse(fs.readFileSync(SRC, 'utf8'));
  const checkedAt = mapping.checkedAt || new Date().toISOString().slice(0, 10);
  const applied = [];
  const missing = [];

  for (const entry of mapping.cities) {
    const file = path.join(DIR, entry.cityKey + '.json');
    if (!fs.existsSync(file)) {
      missing.push(entry.cityKey);
      continue;
    }
    const doc = JSON.parse(fs.readFileSync(file, 'utf8'));
    const cur = (doc.history || [])[(doc.history || []).length - 1];
    if (!cur) {
      missing.push(entry.cityKey);
      continue;
    }

    cur.sources = [{
      publisher: entry.publisher,
      url: entry.url || '',
      retrievedAt: checkedAt,
      note: entry.note || ''
    }];
    cur.verifiedAt = checkedAt;

    if (entry.matches) {
      cur.effectiveFrom = entry.effectiveFrom;
      cur.effectiveApprox = false;
      if (entry.publishedAt) cur.publishedAt = entry.publishedAt;
      cur.confidence = 'official';
      delete cur.officialUpdate;
    } else {
      // 数值仍是旧口径：不动 bases，但把官方事实留在条目里，供下游提示与后续升级
      cur.confidence = 'stale';
      cur.officialUpdate = {
        min: entry.official.min,
        max: entry.official.max,
        effectiveFrom: entry.effectiveFrom,
        publishedAt: entry.publishedAt || null,
        url: entry.url,
        publisher: entry.publisher,
        checkedAt,
        note: entry.note || ''
      };
    }

    applied.push({ cityKey: entry.cityKey, matches: !!entry.matches, effectiveFrom: cur.effectiveFrom });
    if (!DRY) fs.writeFileSync(file, JSON.stringify(doc, null, 2) + '\n');
  }

  const ok = applied.filter(x => x.matches).length;
  const stale = applied.length - ok;
  console.log(`[apply-city-sources] ${DRY ? '(dry-run) ' : ''}写入 ${applied.length} 城：确认 ${ok}，待升级 ${stale}`);
  if (missing.length) console.log('[apply-city-sources] 缺城市文件：' + missing.join(', '));
  for (const row of applied) {
    console.log(`  ${row.matches ? '✓' : '!'} ${row.cityKey}  effectiveFrom=${row.effectiveFrom}${row.matches ? '' : '（本地仍为旧口径）'}`);
  }
}

main();
