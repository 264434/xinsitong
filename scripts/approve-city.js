'use strict';
/**
 * 城市口径治理闭环：把待审变更合入真源，并重建派生数据。
 *
 *   node scripts/approve-city.js --list                         # 看待审队列
 *   node scripts/approve-city.js --key shenzhen [--by 张三]      # 合入待审变更（写 history + effectiveFrom）
 *   node scripts/approve-city.js --key shenzhen --no-rebuild     # 只合入，不重建（离线/快速验证）
 *   node scripts/approve-city.js shenzhen 2026 张三              # 旧用法：只给现有版本盖章
 *
 * --key 模式做三件事：
 *   1) 用 sync/publish 的 publish() 追加 history 版本（bases 合并上一版，写 effectiveFrom），confidence=official
 *   2) 从 pending-review 队列移除该条
 *   3) 重建 registry 与数值基线（调用现有管道，不新增）
 * 数字只会走「append history」，绝不覆盖历史版本，方便追溯口径何时生效。
 */
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { readReview, publish, REVIEW, DIR } = require('./sync/publish.js');

const ROOT = path.join(__dirname, '..');

/** 待审队列文本输出 */
function pendingText() {
  const list = readReview();
  const lines = [`[approve] 待审 ${list.length} 条`];
  for (const r of list) {
    lines.push(`  ${r.name}(${r.cityKey}) ${r.at} 幅度 ${Math.round((r.jump || 0) * 100)}%`);
    for (const reason of r.reasons || []) lines.push('    - ' + reason);
  }
  return lines.join('\n');
}

/**
 * 合入一条待审变更。
 * @param {string} cityKey 真源城市 key
 * @param {{approver?:string}} opts
 * @returns {object} { ok, historyBefore, historyAfter, ... } 或 { error, code }
 */
function approveKey(cityKey, opts) {
  const o = opts || {};
  const key = String(cityKey || '').trim();
  if (!key) return { error: '缺少 cityKey', code: 'BAD_KEY' };

  const list = readReview();
  const hit = list.filter(r => r && r.cityKey === key).pop();
  if (!hit) {
    const pending = Array.from(new Set(list.map(r => r && r.cityKey).filter(Boolean)));
    return {
      error: '待审队列里没有 ' + key,
      code: 'NOT_PENDING',
      pending,
      hint: '先跑 node scripts/approve-city.js --list 确认是哪个城市待审'
    };
  }
  const proposed = hit.proposed || {};
  if (!proposed.bases || !proposed.effectiveFrom) {
    return { error: '待审条目缺 bases 或 effectiveFrom，无法合入', code: 'BAD_PENDING', got: Object.keys(proposed) };
  }

  const file = path.join(DIR, key + '.json');
  if (!fs.existsSync(file)) return { error: '找不到城市文件：' + file, code: 'NO_CITY_FILE' };

  const doc = JSON.parse(fs.readFileSync(file, 'utf8'));
  const before = (doc.history || []).length;
  const version = publish(doc, proposed, {
    year: proposed.year,
    approver: o.approver || 'manual',
    confidence: 'official',
    fieldNote: '人工确认合入待审变更'
  });

  // 只移除被合入的这一条（同城多条待审时其余保留）
  const left = list.filter(r => r !== hit);
  fs.mkdirSync(path.dirname(REVIEW), { recursive: true });
  fs.writeFileSync(REVIEW, JSON.stringify(left, null, 2) + '\n');

  return {
    ok: true,
    cityKey: key,
    name: doc.name,
    year: version.year,
    effectiveFrom: version.effectiveFrom,
    approvedBy: version.approvedBy,
    historyBefore: before,
    historyAfter: (doc.history || []).length,
    pendingLeft: left.length
  };
}

/** 重建派生数据：registry + 数值基线（顺序执行，单步失败不影响已合入的真源） */
function rebuild() {
  const steps = [
    ['registry', ['scripts/build-city-registry.js']],
    ['baseline', ['scripts/eval.js', '--update']]
  ];
  const out = [];
  for (const [name, args] of steps) {
    const r = spawnSync(process.execPath, args, { cwd: ROOT, encoding: 'utf8', timeout: 180000 });
    const ok = r.status === 0;
    const tail = String((ok ? r.stdout : r.stderr) || '').trim().split('\n').slice(-1)[0];
    out.push({ name, ok, detail: ok ? tail : (tail || '退出码 ' + r.status) });
    console.log(`[approve] 重建 ${name}：${ok ? '完成' : '失败'} ${tail || ''}`);
  }
  return out;
}

/* ---------------- CLI ---------------- */

function argOf(name) {
  const i = process.argv.indexOf(name);
  return i > 0 && process.argv[i + 1] && !process.argv[i + 1].startsWith('--') ? process.argv[i + 1] : '';
}

if (require.main === module) {
  const args = process.argv.slice(2);

  if (args.includes('--list')) {
    console.log(pendingText());
    process.exit(0);
  }

  const key = argOf('--key');
  if (key) {
    const r = approveKey(key, { approver: argOf('--by') || 'manual' });
    if (r.error) {
      console.error('[approve] 失败：' + r.error);
      if (r.pending && r.pending.length) console.error('  待审中：' + r.pending.join(', '));
      process.exit(1);
    }
    console.log(`[approve] ${r.name}(${r.cityKey}) 已合入 ${r.year} 年度口径，自 ${r.effectiveFrom} 生效`);
    console.log(`[approve] history ${r.historyBefore} → ${r.historyAfter} 条，待审剩 ${r.pendingLeft} 条，确认人 ${r.approvedBy}`);
    if (!args.includes('--no-rebuild')) rebuild();
    process.exit(0);
  }

  // 旧用法：只给指定年度版本盖确认章，不动数字
  const [cityKey, yearArg, approver] = args;
  if (!cityKey || !approver) {
    console.error('用法: node scripts/approve-city.js --key <cityKey> [--by <确认人>] [--no-rebuild]');
    console.error('      node scripts/approve-city.js --list');
    console.error('      node scripts/approve-city.js <cityKey> [year] <approver>   # 旧用法：只盖章');
    process.exit(1);
  }

  const file = path.join(DIR, cityKey + '.json');
  if (!fs.existsSync(file)) {
    console.error('[approve] 找不到城市文件: ' + file);
    process.exit(1);
  }
  const doc = JSON.parse(fs.readFileSync(file, 'utf8'));
  const target = yearArg && /^\d{4}$/.test(yearArg)
    ? (doc.history || []).find(h => h.year === Number(yearArg))
    : (doc.history || [])[0];

  if (!target) {
    console.error('[approve] 找不到对应年度的版本');
    process.exit(1);
  }

  target.approvedBy = approver;
  target.approvedAt = new Date().toISOString().slice(0, 10);
  if (!(target.derivedFields || []).length && !Object.keys(target.fieldNotes || {}).filter(k => !k.endsWith('Source')).length) {
    target.confidence = 'official';
  }
  fs.writeFileSync(file, JSON.stringify(doc, null, 2) + '\n');

  // 若在待审队列里，一并移除
  const list = readReview();
  const left = list.filter(r => !(r.cityKey === cityKey && (!yearArg || String(r.proposed && r.proposed.year) === yearArg)));
  if (left.length !== list.length) {
    fs.writeFileSync(REVIEW, JSON.stringify(left, null, 2) + '\n');
  }

  console.log(`[approve] ${doc.name}(${cityKey}) ${target.year} 年度已由 ${approver} 确认，confidence=${target.confidence}`);
}

module.exports = { approveKey, rebuild, pendingText };
