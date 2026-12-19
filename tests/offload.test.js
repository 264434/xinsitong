/**
 * 不丢信息：大输出卸载 + 压缩前存档
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'keep-'));
process.env.OFFLOAD_DIR = path.join(TMP, 'offload');
process.env.ARCHIVE_DIR = path.join(TMP, 'archives');

const offload = require('../server/offload.js');
const archive = require('../server/archive.js');
const context = require('../server/context.js');
const readOffload = require('../server/tools/readOffload.js');

test.after(() => {
  try { fs.rmSync(TMP, { recursive: true, force: true }); } catch (e) {}
});

test('卸载 → 回读：内容一字不差，同内容只存一份', () => {
  const text = 'x'.repeat(5000);
  const a = offload.put(text, { reason: 't' });
  const b = offload.put(text, { reason: 't' });
  assert.strictEqual(a.id, b.id, '同内容幂等');
  assert.strictEqual(a.chars, 5000);
  const got = offload.get(a.id, 0, 10000);
  assert.strictEqual(got.total, 5000);
  assert.strictEqual(got.text, text);
  assert.strictEqual(got.next, null);
});

test('分片回读：offset/limit 生效，next 指向下一片', () => {
  const text = Array.from({ length: 300 }, (_, i) => '行' + i).join('\n');
  const { id } = offload.put(text);
  const p1 = offload.get(id, 0, 100);
  const p2 = offload.get(id, p1.next, 100);
  assert.strictEqual(p1.text.length, 100);
  assert.strictEqual(typeof p1.next, 'number');
  assert.notStrictEqual(p1.text, p2.text);
  assert.strictEqual(p1.text + p2.text, offload.get(id, 0, 200).text);
});

test('非法 id 被拒（不接受路径）', () => {
  assert.ok(offload.get('../../.env').error);
  assert.ok(offload.get('of_zzzz').error);
  assert.ok(offload.get('of_1234567890abcdef').error, '不存在的 id 给明确错误而非抛异常');
});

test('上下文投影：超预算走卸载，不再直接丢信息', () => {
  const big = { rows: Array.from({ length: 400 }, (_, i) => ({ k: '字段' + i, v: '值' + i })) };
  const out = context.projectTool('lookupParams', big);
  assert.strictEqual(out.offloaded, true);
  assert.ok(/^of_[a-f0-9]{16}$/.test(out.id));
  assert.ok(out.preview.length > 0, '留预览给模型判断');
  const back = readOffload.run({ id: out.id, limit: 20000 });
  assert.ok(back.total > 900 * 3);
  assert.ok(back.text.includes('字段0'), '回读拿到完整内容');
});

test('小结果不触发卸载（避免无谓写盘）', () => {
  const small = { ok: true, n: 1 };
  assert.deepStrictEqual(context.projectTool('lookupParams', small), small);
});

test('压缩前存档：save → list → read 可追原文', () => {
  const threadId = 'th_test1234';
  const messages = [{ role: 'user', content: '深圳22K' }, { role: 'assistant', content: '好的' }];
  const file = archive.save(threadId, { messages, droppedPreview: '用户：深圳22K' });
  assert.ok(file && fs.existsSync(file));
  const files = archive.list(threadId);
  assert.strictEqual(files.length, 1);
  const back = archive.read(files[0]);
  assert.strictEqual(back.threadId, threadId);
  assert.strictEqual(back.messages[0].content, '深圳22K');
});

test('存档拒绝非法会话 id，不写盘', () => {
  assert.strictEqual(archive.save('../evil', { x: 1 }), null);
  assert.deepStrictEqual(archive.list('../evil'), []);
  assert.strictEqual(archive.read('../../.env'), null);
});

test('过期清理：prune 按天数删除', () => {
  const { id } = offload.put('要过期的内容');
  const f = path.join(offload.DIR, id + '.json');
  const old = Date.now() - 10 * 24 * 3600 * 1000;
  fs.utimesSync(f, new Date(old), new Date(old));
  const removed = offload.prune(3);
  assert.ok(removed >= 1);
  assert.ok(!fs.existsSync(f));
});
