'use strict';
/**
 * 数据资产快照。
 *
 * data/ 是本机唯一不可重建的资产：城市真源、结果清单、threads、exports。
 *   node scripts/snapshot.js             打一份快照到 data/backups/YYYYMMDD-HHmmss/
 *   node scripts/snapshot.js --keep 3    只保留最近 3 份
 *
 * 快照内附 manifest.json（每个文件的 sha256），restore.js 靠它做完整性校验。
 * 备份目录自身不参与备份（否则每备份一次体积翻倍）。
 */

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const DATA_DIR = process.env.DATA_DIR || path.join(ROOT, 'data');
const NAME_RE = /^\d{8}-\d{6}(-\d+)?$/;
const DEFAULT_KEEP = 5;

function sha256(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

/** 递归收集文件（相对 posix 路径）；skipDir 为备份目录自身 */
function walk(dir, base, out, skipDir) {
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const abs = path.join(dir, ent.name);
    if (ent.isDirectory()) {
      if (skipDir && path.resolve(abs) === path.resolve(skipDir)) continue;
      walk(abs, base, out, skipDir);
    } else if (ent.isFile()) {
      out.push(path.relative(base, abs).split(path.sep).join('/'));
    }
  }
  return out;
}

function stamp(now) {
  const d = now || new Date();
  const p = n => String(n).padStart(2, '0');
  return String(d.getFullYear()) + p(d.getMonth() + 1) + p(d.getDate())
    + '-' + p(d.getHours()) + p(d.getMinutes()) + p(d.getSeconds());
}

/** 快照目录名列表，字典序即时间序 */
function listSnapshots(destRoot) {
  const root = destRoot || path.join(DATA_DIR, 'backups');
  if (!fs.existsSync(root)) return [];
  return fs.readdirSync(root, { withFileTypes: true })
    .filter(e => e.isDirectory() && NAME_RE.test(e.name))
    .map(e => e.name)
    .sort();
}

/** 只保留最近 keep 份，返回被删掉的目录名 */
function prune(destRoot, keep) {
  const root = destRoot || path.join(DATA_DIR, 'backups');
  const all = listSnapshots(root);
  const n = keep === undefined ? DEFAULT_KEEP : Math.max(0, Number(keep) || 0);
  const extra = all.slice(0, Math.max(0, all.length - n));
  for (const name of extra) {
    fs.rmSync(path.join(root, name), { recursive: true, force: true });
  }
  return extra;
}

/**
 * 打快照。
 * @param {{src?:string,destRoot?:string,keep?:number,now?:Date}} opts
 */
function snapshot(opts) {
  const o = opts || {};
  const src = o.src || DATA_DIR;
  const destRoot = o.destRoot || path.join(src, 'backups');
  const keep = o.keep === undefined ? DEFAULT_KEEP : o.keep;
  if (!fs.existsSync(src)) {
    return { error: '数据目录不存在：' + src, code: 'NO_SRC' };
  }

  const files = walk(src, src, [], destRoot);
  const name = stamp(o.now);
  let dir = path.join(destRoot, name);
  for (let i = 2; fs.existsSync(dir); i++) dir = path.join(destRoot, name + '-' + i);
  fs.mkdirSync(dir, { recursive: true });

  const entries = [];
  let bytes = 0;
  for (const rel of files) {
    const to = path.join(dir, rel);
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.copyFileSync(path.join(src, rel), to);
    const size = fs.statSync(to).size;
    bytes += size;
    entries.push({ path: rel, size, sha256: sha256(to) });
  }

  const manifest = {
    createdAt: new Date().toISOString(),
    source: src,
    files: entries
  };
  fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify(manifest, null, 2));

  return { ok: true, dir, files: entries.length, bytes, pruned: prune(destRoot, keep) };
}

/* ---------------- CLI ---------------- */

function arg(name, dflt) {
  const i = process.argv.indexOf(name);
  return i > 0 && process.argv[i + 1] ? process.argv[i + 1] : dflt;
}

if (require.main === module) {
  const r = snapshot({ keep: arg('--keep', DEFAULT_KEEP) });
  if (r.error) {
    console.error('[snapshot] 失败：' + r.error);
    process.exit(1);
  }
  console.log('[snapshot] 已生成：' + r.dir);
  console.log('[snapshot] 文件 ' + r.files + ' 个，共 ' + r.bytes + ' 字节');
  if (r.pruned.length) console.log('[snapshot] 已清理旧快照：' + r.pruned.join(', '));
}

module.exports = { snapshot, prune, listSnapshots, sha256, walk, DATA_DIR, DEFAULT_KEEP, NAME_RE };
