'use strict';
/**
 * 年度增量同步入口（最小闭环）
 *
 *   node scripts/sync/index.js                # dry-run：只探测与判定，不改数据
 *   node scripts/sync/index.js --apply        # 变更城市写入待审队列（仍不自动改参数）
 *   node scripts/sync/index.js --limit=5      # 只处理前 N 个到期城市，便于先验证
 *
 * 为什么默认不自动发布：参数错 = 用户拿错数字去谈薪。管道只负责「发现变化」，
 * 发布走人工确认（approve-city.js），避免无人值守时改坏数据。
 */
const fs = require('fs');
const path = require('path');
const probeLib = require('./probe.js');
const diffLib = require('./diff.js');
const { decide, queueReview } = require('./publish.js');

const DIR = path.join(__dirname, '..', '..', 'data', 'cities');

function loadDocs() {
  const out = [];
  for (const f of fs.readdirSync(DIR)) {
    if (!f.endsWith('.json')) continue;
    try { out.push(JSON.parse(fs.readFileSync(path.join(DIR, f), 'utf8'))); } catch (e) {}
  }
  return out;
}

function sourceOf(doc) {
  const list = (doc.history && doc.history[0] && doc.history[0].sources) || [];
  return list.find(s => /^https?:\/\//.test(String(s.url || '')));
}

async function main() {
  const args = process.argv.slice(2);
  const apply = args.includes('--apply');
  const limitArg = args.find(a => a.startsWith('--limit='));
  const limit = limitArg ? Number(limitArg.split('=')[1]) : 0;

  const state = diffLib.load();
  const docs = loadDocs().filter(d => sourceOf(d));
  const due = diffLib.dueCities(state, docs.map(d => d.cityKey));
  const batch = limit ? due.slice(0, limit) : due;

  console.log(`[sync] 有官方链接 ${docs.length} 城 / 今日到期 ${due.length} 城 / 处理 ${batch.length} 城 / 模式 ${apply ? 'apply' : 'dry-run'}`);

  let changed = 0, failed = 0, unchanged = 0, queued = 0;
  for (const key of batch) {
    const doc = docs.find(d => d.cityKey === key);
    const src = sourceOf(doc);
    const r = await probeLib.probe(src.url);
    if (!r.ok) {
      state[key] = diffLib.markFail(state, key, r.error)[key];
      failed++;
      if (!apply) console.log(`  ✖ ${doc.name} ${r.error}`);
      continue;
    }
    const d = diffLib.diffState(state, key, r.hash);
    state[key] = d.next;
    if (!d.changed) { unchanged++; continue; }

    changed++;
    const cur = doc.history[0];
    const numeric = probeLib.numericLines(r.text);
    const decision = decide(doc, { bases: cur.bases, effectiveFrom: cur.effectiveFrom });

    if (apply) {
      const file = probeLib.saveSnapshot(key, numeric.join('\n'));
      queueReview(doc, {
        changedFile: file,
        url: src.url,
        changedLines: numeric.slice(0, 12)
      }, Object.assign({}, decision, {
        reasons: decision.reasons.length ? decision.reasons : ['页面数字段落发生变化，需人工确认']
      }));
      queued++;
      console.log(`  ! ${doc.name} 页面变化 → 已入待审队列 (${path.basename(file)})`);
    } else {
      console.log(`  ! ${doc.name} 页面变化（dry-run 未落盘），数字段落 ${numeric.length} 条`);
    }
  }

  if (apply) diffLib.save(state);
  console.log(`[sync] 变化 ${changed} / 未变 ${unchanged} / 失败 ${failed} / 入待审 ${queued}`);
}

if (require.main === module) {
  main().catch(e => { console.error('[sync] 失败:', e && e.message); process.exit(1); });
}

module.exports = { main };
