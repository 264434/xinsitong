/**
 * 数据快照与还原：hash 一致、篡改拒绝、保留份数
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { snapshot, prune, listSnapshots, sha256 } = require('../scripts/snapshot.js');
const { restore, verify } = require('../scripts/restore.js');

/** 造一个临时 data 目录：a.txt + sub/b.json */
function makeSrc() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'harness-snap-'));
  fs.writeFileSync(path.join(dir, 'a.txt'), 'hello');
  fs.mkdirSync(path.join(dir, 'sub'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'sub', 'b.json'), JSON.stringify({ n: 1 }));
  return dir;
}

test('快照 → 删文件 → 还原 → hash 一致', () => {
  const src = makeSrc();
  const r = snapshot({ src, destRoot: path.join(src, 'backups') });
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.files, 2);
  assert.ok(fs.existsSync(path.join(r.dir, 'manifest.json')));

  const before = sha256(path.join(src, 'sub', 'b.json'));
  fs.rmSync(path.join(src, 'sub', 'b.json'));
  assert.strictEqual(fs.existsSync(path.join(src, 'sub', 'b.json')), false);

  const back = restore({ from: r.dir, dest: src });
  assert.strictEqual(back.ok, true);
  assert.strictEqual(back.files, 2);
  assert.strictEqual(sha256(path.join(src, 'sub', 'b.json')), before);
});

test('快照不影响被备份目录外的内容，也不把 backups 打进包里', () => {
  const src = makeSrc();
  const destRoot = path.join(src, 'backups');
  snapshot({ src, destRoot });
  const second = snapshot({ src, destRoot });
  assert.strictEqual(second.files, 2, '第二份快照不能把第一份备份算进去');
});

test('manifest 被篡改 → 还原被拒绝，且不覆盖现有数据', () => {
  const src = makeSrc();
  const r = snapshot({ src, destRoot: path.join(src, 'backups') });

  // 篡改：改了 manifest 里的 hash（模拟快照文件被人动过）
  const mp = path.join(r.dir, 'manifest.json');
  const m = JSON.parse(fs.readFileSync(mp, 'utf8'));
  m.files[0].sha256 = '0'.repeat(64);
  fs.writeFileSync(mp, JSON.stringify(m, null, 2));

  fs.writeFileSync(path.join(src, 'a.txt'), 'current-value');
  const bad = restore({ from: r.dir, dest: src });
  assert.strictEqual(bad.code, 'SNAPSHOT_CORRUPT');
  assert.ok(/hash 不一致/.test(bad.problems.join(' ')));
  assert.strictEqual(fs.readFileSync(path.join(src, 'a.txt'), 'utf8'), 'current-value');
});

test('快照文件本身缺失 → 校验失败', () => {
  const src = makeSrc();
  const r = snapshot({ src, destRoot: path.join(src, 'backups') });
  fs.rmSync(path.join(r.dir, 'a.txt'));
  const v = verify(r.dir);
  assert.strictEqual(v.ok, false);
  assert.ok(v.problems.some(p => p.includes('缺文件')));
});

test('缺 manifest → 拒绝还原并给出明确 code', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'harness-nomani-'));
  const r = restore({ from: dir, dest: dir });
  assert.strictEqual(r.code, 'NO_MANIFEST');
  assert.ok(/manifest/.test(r.error));
});

test('dry-run 只校验不落盘', () => {
  const src = makeSrc();
  const r = snapshot({ src, destRoot: path.join(src, 'backups') });
  fs.writeFileSync(path.join(src, 'a.txt'), 'changed');
  const dry = restore({ from: r.dir, dest: src, dryRun: true });
  assert.strictEqual(dry.ok, true);
  assert.strictEqual(dry.dryRun, true);
  assert.strictEqual(fs.readFileSync(path.join(src, 'a.txt'), 'utf8'), 'changed');
});

test('只保留最近 N 份，按时间序删最旧', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'harness-prune-'));
  for (const name of ['20260101-000000', '20260102-000000', '20260103-000000', '20260104-000000']) {
    fs.mkdirSync(path.join(root, name), { recursive: true });
  }
  assert.deepStrictEqual(listSnapshots(root).length, 4);
  const pruned = prune(root, 2);
  assert.deepStrictEqual(pruned, ['20260101-000000', '20260102-000000']);
  assert.deepStrictEqual(listSnapshots(root), ['20260103-000000', '20260104-000000']);
});

test('同一秒内多次快照不互相覆盖', () => {
  const src = makeSrc();
  const destRoot = path.join(src, 'backups');
  const now = new Date(2026, 0, 1, 12, 0, 0);
  const a = snapshot({ src, destRoot, now, keep: 5 });
  const b = snapshot({ src, destRoot, now, keep: 5 });
  assert.notStrictEqual(a.dir, b.dir);
  assert.ok(fs.existsSync(path.join(b.dir, 'manifest.json')));
});
