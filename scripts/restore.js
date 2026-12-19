'use strict';
/**
 * 从快照还原 data/。
 *
 *   node scripts/restore.js                         还原最近一份快照
 *   node scripts/restore.js --from data/backups/20260101-120000
 *   node scripts/restore.js --from ... --dry-run    只校验不落盘
 *
 * 还原前逐个文件比对 manifest 里的 sha256：任何一个不一致就整体拒绝，
 * 不写入半套数据（宁可不动，也不要用坏数据覆盖好数据）。
 */

const fs = require('fs');
const path = require('path');
const { sha256, listSnapshots, DATA_DIR } = require('./snapshot.js');

/** 校验快照完整性：返回 { ok, manifest, problems } */
function verify(snapshotDir) {
  const problems = [];
  const manifestPath = path.join(snapshotDir, 'manifest.json');
  if (!fs.existsSync(manifestPath)) {
    return { ok: false, problems: ['缺少 manifest.json'], code: 'NO_MANIFEST' };
  }
  let manifest;
  try {
    manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  } catch (e) {
    return { ok: false, problems: ['manifest.json 不是合法 JSON：' + e.message], code: 'BAD_MANIFEST' };
  }
  if (!manifest || !Array.isArray(manifest.files)) {
    return { ok: false, problems: ['manifest.json 缺少 files 数组'], code: 'BAD_MANIFEST' };
  }
  for (const f of manifest.files) {
    if (!f || typeof f.path !== 'string' || typeof f.sha256 !== 'string') {
      problems.push('manifest 条目格式错误：' + JSON.stringify(f).slice(0, 80));
      continue;
    }
    const abs = path.join(snapshotDir, f.path);
    if (!fs.existsSync(abs)) {
      problems.push('快照缺文件：' + f.path);
      continue;
    }
    const got = sha256(abs);
    if (got !== f.sha256) {
      problems.push('hash 不一致：' + f.path + '（manifest ' + f.sha256.slice(0, 12) + '…，实际 ' + got.slice(0, 12) + '…）');
    }
  }
  return { ok: problems.length === 0, manifest, problems };
}

/**
 * 还原。
 * @param {{from?:string,dest?:string,dryRun?:boolean}} opts
 */
function restore(opts) {
  const o = opts || {};
  const dest = o.dest || DATA_DIR;
  const from = o.from || latest();
  if (!from) {
    return { error: '没有可用快照（' + path.join(dest, 'backups') + ' 为空），请先跑 node scripts/snapshot.js', code: 'NO_SNAPSHOT' };
  }
  if (!fs.existsSync(from)) {
    return { error: '快照目录不存在：' + from, code: 'NO_SNAPSHOT' };
  }

  const v = verify(from);
  if (!v.ok) {
    return {
      error: '快照校验未通过，已拒绝还原（不会覆盖现有数据）：' + v.problems.slice(0, 3).join('；'),
      // manifest 缺失/坏 → NO_MANIFEST / BAD_MANIFEST；文件对不上 → SNAPSHOT_CORRUPT
      code: v.code || 'SNAPSHOT_CORRUPT',
      problems: v.problems
    };
  }

  let restored = 0;
  let bytes = 0;
  for (const f of v.manifest.files) {
    const src = path.join(from, f.path);
    const to = path.join(dest, f.path);
    if (!o.dryRun) {
      fs.mkdirSync(path.dirname(to), { recursive: true });
      fs.copyFileSync(src, to);
      if (sha256(to) !== f.sha256) {
        return { error: '还原后 hash 校验失败：' + f.path, code: 'RESTORE_MISMATCH', restored };
      }
    }
    restored++;
    bytes += f.size || 0;
  }
  return { ok: true, from, files: restored, bytes, dryRun: !!o.dryRun };
}

function latest(destRoot) {
  const all = listSnapshots(destRoot);
  return all.length ? path.join(destRoot || path.join(DATA_DIR, 'backups'), all[all.length - 1]) : '';
}

/* ---------------- CLI ---------------- */

function arg(name) {
  const i = process.argv.indexOf(name);
  return i > 0 && process.argv[i + 1] && !process.argv[i + 1].startsWith('--') ? process.argv[i + 1] : '';
}

if (require.main === module) {
  const r = restore({ from: arg('--from') || '', dryRun: process.argv.includes('--dry-run') });
  if (r.error) {
    console.error('[restore] 失败：' + r.error);
    if (r.problems) r.problems.slice(0, 10).forEach(p => console.error('  - ' + p));
    process.exit(1);
  }
  console.log('[restore] ' + (r.dryRun ? '校验通过（未落盘）：' : '已还原：') + r.from);
  console.log('[restore] 文件 ' + r.files + ' 个，共 ' + r.bytes + ' 字节');
}

module.exports = { restore, verify, latest };
