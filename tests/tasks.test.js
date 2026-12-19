/**
 * 异步任务：状态机、失败保留错误、重启恢复、超时轮询、飞书导出入队
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

// 隔离：任务落盘到临时目录
const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'harness-tasks-'));
process.env.TASKS_DIR = DIR;
process.env.TASKS_MAX_KEEP = '3';
process.env.EXPORT_WAIT_MS = '3000';

const tasks = require('../server/tasks.js');

tasks.register('echo', async (p) => ({ shout: String(p.text || '').toUpperCase() }));
tasks.register('boom', async () => {
  throw Object.assign(new Error('上游 503'), { code: 'UPSTREAM_DOWN' });
});
tasks.register('slow', async () => {
  await new Promise(r => setTimeout(r, 300));
  return { done: true };
});

test('提交 → queued → done，结果与落盘文件一致', async () => {
  const sub = tasks.submit({ type: 'echo', payload: { text: 'hi' }, label: '回声' });
  assert.strictEqual(sub.ok, true);
  assert.ok(sub.taskId);
  const t = await tasks.waitFor(sub.taskId, 3000, 10);
  assert.strictEqual(t.status, 'done');
  assert.deepStrictEqual(t.result, { shout: 'HI' });
  assert.ok(t.startedAt && t.finishedAt);
  const file = JSON.parse(fs.readFileSync(path.join(DIR, sub.taskId + '.json'), 'utf8'));
  assert.strictEqual(file.status, 'done');
  assert.deepStrictEqual(file.result, { shout: 'HI' });
});

test('执行失败：状态 failed，错误信息与 code 保留', async () => {
  const sub = tasks.submit({ type: 'boom' });
  const t = await tasks.waitFor(sub.taskId, 3000, 10);
  assert.strictEqual(t.status, 'failed');
  assert.strictEqual(t.error.message, '上游 503');
  assert.strictEqual(t.error.code, 'UPSTREAM_DOWN');
  assert.strictEqual(t.result, null);
});

test('未知类型直接拒绝，不入队', () => {
  const r = tasks.submit({ type: 'not-exist' });
  assert.strictEqual(r.code, 'BAD_TASK_TYPE');
  assert.ok(r.expected.includes('echo'));
  assert.strictEqual(tasks.submit({}).code, 'BAD_TASK');
});

test('waitFor 超时返回当时状态，不是异常', async () => {
  const sub = tasks.submit({ type: 'slow' });
  const t = await tasks.waitFor(sub.taskId, 20, 5);
  assert.ok(t.status === 'queued' || t.status === 'running');
  const done = await tasks.waitFor(sub.taskId, 3000, 10);
  assert.strictEqual(done.status, 'done');
});

test('进程重启：未完成的 queued/running 被标记 interrupted，不自动重跑', () => {
  const id = 'trestart0001';
  fs.writeFileSync(path.join(DIR, id + '.json'), JSON.stringify({
    id, type: 'echo', label: '重启前', payload: {}, status: 'running',
    createdAt: new Date().toISOString(), startedAt: new Date().toISOString(),
    finishedAt: null, result: null, error: null, attempts: 1
  }));
  const r = tasks.load();
  assert.ok(r.interrupted >= 1);
  const t = tasks.get(id);
  assert.strictEqual(t.status, 'interrupted');
  assert.strictEqual(t.error.code, 'INTERRUPTED');
  assert.strictEqual(t.result, null);
});

test('任务只保留最近 N 份（TASKS_MAX_KEEP=3）', async () => {
  for (let i = 0; i < 4; i++) {
    const sub = tasks.submit({ type: 'echo', payload: { text: 'p' + i } });
    await tasks.waitFor(sub.taskId, 3000, 10);
  }
  const files = fs.readdirSync(DIR).filter(f => f.endsWith('.json'));
  assert.ok(files.length <= 3, '实际保留 ' + files.length + ' 份');
});

test('飞书导出走任务：没凭证时返回结构化错误（含 needConfig）', async () => {
  require('../server/tools/exportToFeishu.js');
  const tool = require('../server/tools/exportToFeishu.js');
  const r = await tool.run({ title: '测试文档', markdown: '# 标题\n\n正文' });
  assert.ok(r.error, '无凭证时应报错');
  assert.strictEqual(r.code, 'NO_CREDENTIALS');
  assert.deepStrictEqual(r.needConfig, ['FEISHU_APP_ID', 'FEISHU_APP_SECRET', 'FEISHU_FOLDER_TOKEN']);
  assert.ok(r.taskId, '错误也要带 taskId，便于排查');
  const t = tasks.get(r.taskId);
  assert.strictEqual(t.type, 'export:feishu');
  assert.strictEqual(t.status, 'failed');
});

test('飞书导出成功路径：任务 done 后返回文档 url', async () => {
  const feishu = require('../server/feishu.js');
  const tool = require('../server/tools/exportToFeishu.js');
  const orig = feishu.createDoc;
  feishu.createDoc = async (title) => ({ title, documentId: 'doc_1', url: 'https://feishu.cn/docx/doc_1', blocks: 3 });
  try {
    const r = await tool.run({ title: '杭州 22K', markdown: '# 报告' });
    assert.strictEqual(r.ok, true);
    assert.strictEqual(r.url, 'https://feishu.cn/docx/doc_1');
    assert.ok(r.taskId);
    const t = tasks.get(r.taskId);
    assert.strictEqual(t.status, 'done');
    assert.strictEqual(t.result.url, 'https://feishu.cn/docx/doc_1');
  } finally {
    feishu.createDoc = orig;
  }
});

test('空 markdown 不提交任务', async () => {
  const tool = require('../server/tools/exportToFeishu.js');
  const before = fs.readdirSync(DIR).length;
  const r = await tool.run({ title: 'x', markdown: '   ' });
  assert.ok(/markdown 不能为空/.test(r.error));
  assert.strictEqual(fs.readdirSync(DIR).length, before);
});
