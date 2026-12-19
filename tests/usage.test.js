/**
 * 用量落盘与日报聚合：追加、跨日分文件、坏行跳过、成本只在有单价时计算
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'harness-usage-'));
process.env.USAGE_DIR = DIR;

const usage = require('../server/usage.js');

function clear() {
  for (const f of fs.readdirSync(DIR)) fs.rmSync(path.join(DIR, f), { force: true });
}

test('追加与读回：字段补齐，tokens = prompt + completion', () => {
  clear();
  const at = new Date(2026, 0, 5, 10, 0, 0).getTime();
  usage.append({ runId: 'run_a', promptTokens: 1200, completionTokens: 300, calls: 2, rounds: 3, ms: 1500, at });
  const rows = usage.read('2026-01-05');
  assert.strictEqual(rows.length, 1);
  assert.strictEqual(rows[0].tokens, 1500);
  assert.strictEqual(rows[0].retries, 0);
  assert.strictEqual(rows[0].model, '');
  assert.ok(fs.existsSync(path.join(DIR, '2026-01-05.jsonl')));
});

test('跨日：按本地日期分文件，日报逐日一行', () => {
  clear();
  usage.append({ runId: 'r1', promptTokens: 100, completionTokens: 20, calls: 1, ms: 1000, at: new Date(2026, 0, 6, 23, 30, 0).getTime() });
  usage.append({ runId: 'r2', promptTokens: 100, completionTokens: 20, calls: 1, ms: 3000, at: new Date(2026, 0, 7, 0, 30, 0).getTime() });
  assert.deepStrictEqual(usage.listDays(), ['2026-01-06', '2026-01-07']);
  const rep = usage.report(7, {});
  assert.strictEqual(rep.length, 2);
  assert.strictEqual(rep[0].runs, 1);
  assert.strictEqual(rep[1].avgMs, 3000);
});

test('聚合：调用数 / 429 / 重试 / 平均耗时 / token 合计正确', () => {
  clear();
  usage.append({ runId: 'a', promptTokens: 1000, completionTokens: 500, calls: 3, rounds: 4, retries: 1, rateLimited: 2, ms: 2000, at: Date.now() });
  usage.append({ runId: 'b', promptTokens: 2000, completionTokens: 500, calls: 1, rounds: 2, retries: 0, rateLimited: 0, ms: 4000, at: Date.now() });
  const day = usage.listDays()[0];
  const agg = usage.aggregate(usage.read(day));
  assert.strictEqual(agg.runs, 2);
  assert.strictEqual(agg.calls, 4);
  assert.strictEqual(agg.rateLimited, 2);
  assert.strictEqual(agg.retries, 1);
  assert.strictEqual(agg.promptTokens, 3000);
  assert.strictEqual(agg.completionTokens, 1000);
  assert.strictEqual(agg.avgMs, 3000);
  assert.strictEqual(agg.cost, null, '没配单价就不编成本');
});

test('成本：配了单价才计算（元/千 token）', () => {
  clear();
  usage.append({ runId: 'c', promptTokens: 1000, completionTokens: 1000, at: Date.now() });
  const day = usage.listDays()[0];
  const agg = usage.aggregate(usage.read(day), { input: 0.001, output: 0.002 });
  assert.strictEqual(agg.cost, 0.003);
});

test('坏行被跳过，不影响其余记录', () => {
  clear();
  usage.append({ runId: 'ok1', promptTokens: 10, at: new Date(2026, 1, 1, 9, 0, 0).getTime() });
  fs.appendFileSync(path.join(DIR, '2026-02-01.jsonl'), '{"runId": broken\n');
  usage.append({ runId: 'ok2', promptTokens: 20, at: new Date(2026, 1, 1, 9, 1, 0).getTime() });
  const rows = usage.read('2026-02-01');
  assert.deepStrictEqual(rows.map(r => r.runId), ['ok1', 'ok2']);
});

test('没有记录时返回空数组，而不是抛错', () => {
  clear();
  assert.deepStrictEqual(usage.read('2020-01-01'), []);
  assert.deepStrictEqual(usage.report(7, {}), []);
  assert.strictEqual(usage.aggregate([], {}).runs, 0);
});
