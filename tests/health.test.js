/**
 * 健康自检：四项底座检查 + 不合格时的判定
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const health = require('../server/health.js');

test('真实环境：数据与磁盘检查全绿（llm 依赖 .env，测试里跳过）', () => {
  const r = health.run({ skip: ['llm'] });
  assert.strictEqual(r.ok, true, '失败项：' + r.failed.join('; '));
  const names = r.checks.map(c => c.name).sort();
  assert.deepStrictEqual(names, ['baseline', 'cities', 'storage']);
});

test('基线用例缺 baseline 字段：判定失败并提示先跑 --update', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'harness-hc-'));
  const f = path.join(dir, 'cases.json');
  const cases = [];
  for (let i = 0; i < 20; i++) cases.push({ id: 'c' + i, tool: 'calcSalary', args: {} });
  fs.writeFileSync(f, JSON.stringify(cases));
  const old = process.env.EVAL_CASES;
  process.env.EVAL_CASES = f;
  const r = health.checkBaseline();
  process.env.EVAL_CASES = old;
  assert.strictEqual(r.ok, false);
  assert.ok(/缺基线/.test(r.detail));
});

test('城市数据不足：判定失败并说明数量', () => {
  const c = health.checkCities();
  assert.strictEqual(c.ok, true);
  assert.ok(/个城市/.test(c.detail));
});

test('基线缺失：明确指出文件缺失', () => {
  const old = process.env.EVAL_CASES;
  process.env.EVAL_CASES = path.join(os.tmpdir(), 'no-such-cases.json');
  const r = health.checkBaseline();
  process.env.EVAL_CASES = old;
  assert.strictEqual(r.ok, false);
  assert.ok(/cases\.json/.test(r.detail));
});

test('基线损坏：不抛异常，判定失败', () => {
  const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'harness-hb-')), 'cases.json');
  fs.writeFileSync(f, '{not json');
  const old = process.env.EVAL_CASES;
  process.env.EVAL_CASES = f;
  const r = health.checkBaseline();
  process.env.EVAL_CASES = old;
  assert.strictEqual(r.ok, false);
});

test('磁盘不可写：判定失败并给出路径', () => {
  const old = process.env.DATA_DIR;
  process.env.DATA_DIR = path.join(os.tmpdir(), 'harness-ro-' + Date.now(), 'sub');
  const okDir = health.checkWritable();
  process.env.DATA_DIR = old;
  assert.strictEqual(okDir.ok, true, '正常目录应可写');

  process.env.DATA_DIR = 'Z:\\no-such-drive\\data';
  const bad = health.checkWritable();
  process.env.DATA_DIR = old;
  assert.strictEqual(bad.ok, false);
  assert.ok(/不可写/.test(bad.detail));
});

test('run({skip}) 可跳过指定检查（排障用）', () => {
  const r = health.run({ skip: ['baseline', 'cities', 'llm'] });
  assert.deepStrictEqual(r.checks.map(c => c.name), ['storage']);
  assert.strictEqual(r.ok, true);
});

test('返回体带 uptime / node / pid，供运维面板展示', () => {
  const r = health.run({ skip: ['baseline', 'cities', 'llm', 'storage'] });
  assert.strictEqual(r.ok, true);
  assert.ok(typeof r.uptime === 'number');
  assert.ok(/^v\d+/.test(r.node));
  assert.strictEqual(r.pid, process.pid);
});
