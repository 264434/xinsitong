/**
 * 用户偏好持久化：写入、读取、动态提示、非法值拒绝
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

// 隔离：偏好写到临时目录，不污染真实 data/
const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'harness-prefs-'));
process.env.PREFS_DIR = DIR;

const prefs = require('../server/prefs.js');

test.beforeEach(() => prefs.reset());

test('写入后能读回（文件持久化）', () => {
  const r = prefs.save({ socialBaseMode: 'min', housingFundRate: 0.05 });
  assert.strictEqual(r.ok, true);
  const back = prefs.load();
  assert.strictEqual(back.socialBaseMode, 'min');
  assert.strictEqual(back.housingFundRate, 0.05);
  assert.ok(back.updatedAt);
  assert.ok(fs.existsSync(path.join(DIR, 'prefs.json')));
});

test('多次写入是合并，不是覆盖', () => {
  prefs.save({ socialBaseMode: 'min' });
  prefs.save({ style: 'concise' });
  const p = prefs.load();
  assert.strictEqual(p.socialBaseMode, 'min');
  assert.strictEqual(p.style, 'concise');
});

test('非法值被拒绝，且不写坏文件', () => {
  const bad = prefs.save({ socialBaseMode: 'lowest' });
  assert.strictEqual(bad.code, 'BAD_PREF');
  assert.ok(/min \/ actual \/ max/.test(bad.error));
  const bad2 = prefs.save({ housingFundRate: 5 });
  assert.strictEqual(bad2.code, 'BAD_PREF');
  assert.ok(/0\.05/.test(bad2.error));
  const bad3 = prefs.save({ unknownKey: 1 });
  assert.strictEqual(bad3.code, 'BAD_PREF');
  assert.deepStrictEqual(prefs.load(), {});
});

test('hint：没有偏好时为空串（不占 token）', () => {
  assert.strictEqual(prefs.hint(), '');
});

test('hint：有偏好时输出人话，且以【用户偏好】开头', () => {
  prefs.save({ socialBaseMode: 'min', housingFundRate: 0.05, style: 'concise', city: '杭州' });
  const h = prefs.hint();
  assert.ok(h.startsWith('【用户偏好】'));
  assert.ok(/最低基数/.test(h));
  assert.ok(/5%/.test(h));
  assert.ok(/简洁/.test(h));
  assert.ok(/杭州/.test(h));
});

test('偏好不进静态前缀：buildStaticPrompt 输出不受偏好影响', () => {
  const { buildStaticPrompt } = require('../server/prompt.js');
  const before = buildStaticPrompt();
  prefs.save({ socialBaseMode: 'min' });
  assert.strictEqual(buildStaticPrompt(), before);
});

test('rememberPref 工具：写偏好并回带提示', () => {
  const tool = require('../server/tools/rememberPref.js');
  const r = tool.run({ socialBaseMode: 'min' });
  assert.strictEqual(r.ok, true);
  assert.ok(/最低基数/.test(r.hint));
  assert.strictEqual(tool.level, 'write-local', '写本地文件，必须标 write-local');
  const empty = tool.run({});
  assert.strictEqual(empty.code, 'BAD_PREF');
});
