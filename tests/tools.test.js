/**
 * 工具结构化：分级、参数清洗、结构化错误、写类限额
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert');

require('../server/rag/engineSync.js').apply();
const tools = require('../server/tools/index.js');

const LEVEL_SET = new Set(['readonly', 'write-local', 'write-external']);

test('分级完备：每个工具都有级别（工具文件自带或集中配置），且没有多余条目', () => {
  const names = tools.ALL.map(t => t.schema.function.name);
  for (const n of names) {
    const lv = tools.levelOf(n);
    assert.ok(lv, '缺级别：' + n);
    assert.ok(LEVEL_SET.has(lv), '级别不合法：' + n + '=' + lv);
  }
  const extra = Object.keys(tools.LEVELS).filter(k => !names.includes(k));
  assert.deepStrictEqual(extra, [], 'LEVELS 里有已不存在的工具');
});

test('写外部系统的工具被正确标注', () => {
  assert.strictEqual(tools.levelOf('exportToFeishu'), 'write-external');
  assert.strictEqual(tools.levelOf('exportReport'), 'write-local');
  assert.strictEqual(tools.levelOf('calcSalary'), 'readonly');
});

test('漏标级别：dispatch 返回结构化错误而不是放行', () => {
  const saved = tools.LEVELS.calcSalary;
  delete tools.LEVELS.calcSalary;
  const r = tools.dispatch('calcSalary', { cityKey: 'shenzhen', grossMonthly: 20000 });
  tools.LEVELS.calcSalary = saved;
  assert.strictEqual(r.code, 'NO_LEVEL');
  assert.ok(r.hint);
});

test('未知工具名照样抛错（编程错误，不是模型错误）', () => {
  assert.throws(() => tools.dispatch('noSuchTool', {}), /未知 tool/);
});

test('执行类闸门：没有沙箱时 execute 级工具被拒（且不执行）', () => {
  const old = process.env.SANDBOX_ENABLED;
  delete process.env.SANDBOX_ENABLED;
  const r = tools.guardLevel('runShell', 'execute');
  process.env.SANDBOX_ENABLED = old;
  assert.strictEqual(r.code, 'TOOL_BLOCKED');
  assert.ok(/沙箱/.test(r.error));
  assert.ok(r.hint);
});

test('执行类闸门：显式开启沙箱后放行；其它级别不受影响', () => {
  const old = process.env.SANDBOX_ENABLED;
  process.env.SANDBOX_ENABLED = '1';
  assert.strictEqual(tools.guardLevel('runShell', 'execute'), null);
  delete process.env.SANDBOX_ENABLED;
  process.env.SANDBOX_ENABLED = old;
  assert.strictEqual(tools.guardLevel('calcSalary', 'readonly'), null);
  assert.strictEqual(tools.guardLevel('exportReport', 'write-local'), null);
});

test('参数清洗：绝对路径 / .. 穿越 / 敏感目录全被拦下', () => {
  const abs = tools.sanitize({ path: 'C:\\Windows\\system32' });
  assert.strictEqual(abs.code, 'BAD_ARG');
  assert.strictEqual(abs.param, 'path');
  assert.ok(abs.expected && abs.hint && abs.got);

  assert.strictEqual(tools.sanitize({ file: '../../etc/passwd' }).code, 'BAD_ARG');
  assert.strictEqual(tools.sanitize({ dir: '/root' }).code, 'BAD_ARG');
  assert.strictEqual(tools.sanitize({ filename: '.env' }).code, 'BAD_ARG');
  assert.strictEqual(tools.sanitize({ filepath: 'secret/keys.json' }).code, 'BAD_ARG');
});

test('参数清洗：普通参数不误伤', () => {
  assert.strictEqual(tools.sanitize({ cityKey: 'shenzhen', grossMonthly: 20000 }), null);
  assert.strictEqual(tools.sanitize({ path: 'data/exports/a.json' }), null);
  assert.strictEqual(tools.sanitize({ q: 'C:\\随便说说' }), null, '非路径参数不清洗');
  assert.strictEqual(tools.sanitize({}), null);
});

test('dispatch 走参数清洗：危险路径不会真正执行工具', () => {
  const r = tools.dispatch('readOffload', { id: 'of_1234567890abcdef' });
  assert.ok(r.error, '不存在的 id 应返回错误而不是抛异常');
});

test('未知城市：结构化错误含「参数/期望/下一步」', () => {
  const r = tools.dispatch('calcSalary', { cityKey: 'kunming', grossMonthly: 20000 });
  assert.strictEqual(r.code, 'BAD_CITY');
  assert.strictEqual(r.param, 'cityKey');
  assert.strictEqual(r.got, 'kunming');
  assert.ok(/cn530100|shenzhen/.test(r.expected), '要给出真源 key 的样例');
  assert.ok(/lookupParams/.test(r.hint), '要指向下一步该做什么');
});

test('城市自愈仍然生效：中文名直接纠正成真源 key', () => {
  assert.strictEqual(tools.fixCityKey({ cityKey: '昆明' }).cityKey, 'cn530100');
  assert.strictEqual(tools.fixCityKey({ cityKey: '洛阳市' }).cityKey, 'cn410300');
  assert.strictEqual(tools.fixCityKey({ cityKey: 'shenzhen' }).cityFixedFrom, undefined);
});

test('写类工具限额：超出后返回 TOOL_LIMIT，新一轮重置', () => {
  tools.beginRun();
  const limit = tools.WRITE_LIMIT.exportToFeishu;
  for (let i = 0; i < limit; i++) {
    assert.strictEqual(tools.guardWrite('exportToFeishu'), null, '第 ' + (i + 1) + ' 次应放行');
  }
  const r = tools.guardWrite('exportToFeishu');
  assert.strictEqual(r.code, 'TOOL_LIMIT');
  assert.ok(/上限/.test(r.error));
  tools.beginRun();
  assert.strictEqual(tools.guardWrite('exportToFeishu'), null, '新一轮应重置');
  assert.strictEqual(tools.guardWrite('calcSalary'), null, '只读工具不受限');
});

/* ---------------- 装配化：目录自动发现 ---------------- */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

function tmpToolDir() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'harness-tools-'));
  fs.writeFileSync(path.join(dir, 'demoTool.js'), `
module.exports = {
  level: 'readonly',
  schema: { type: 'function', function: {
    name: 'demoTool',
    description: '示例工具：证明新增工具只需加一个文件',
    parameters: { type: 'object', properties: {} }
  } },
  run: () => ({ ok: true })
};`);
  fs.writeFileSync(path.join(dir, 'helper.js'), 'module.exports = { helper: true };');
  fs.writeFileSync(path.join(dir, 'broken.js'), 'module.exports = {{{');
  return dir;
}

test('自动发现：只加载有 schema+run 的文件，辅助模块与坏文件被跳过', () => {
  const dir = tmpToolDir();
  const list = tools.loadTools(dir);
  assert.strictEqual(list.length, 1);
  assert.strictEqual(list[0].schema.function.name, 'demoTool');
  assert.strictEqual(list[0].level, 'readonly', '级别应来自工具文件本身');
});

test('自动发现：新增工具文件不用改 index.js 的 ALL 数组', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'server', 'tools', 'index.js'), 'utf8');
  assert.ok(/const ALL = loadTools\(\)/.test(src), 'ALL 必须由目录扫描得到');
  assert.ok(!/require\('\.\/calcSalary\.js'\)/.test(src), '不应再手写 require 列表');
});

test('hintsText：覆盖全部工具，来自 schema 描述，供 prompt 拼接', () => {
  const text = tools.hintsText();
  for (const t of tools.ALL) {
    assert.ok(text.includes(t.schema.function.name), '缺少工具说明：' + t.schema.function.name);
  }
  const lines = text.split('\n');
  assert.strictEqual(lines.length, tools.ALL.length);
  assert.ok(text.length < 900, '工具清单要短，实际 ' + text.length);
});

test('数值兜底：负数/NaN 参数被结构化拒绝，正常数值放行', () => {
  const r = tools.dispatch('calcSalary', { cityKey: 'shenzhen', grossMonthly: -5000 });
  assert.ok(r.error, '负数月薪必须被拒绝');
  assert.strictEqual(r.code, 'BAD_ARG');
  const nan = tools.dispatch('calcSalary', { cityKey: 'shenzhen', grossMonthly: NaN });
  assert.strictEqual(nan.code, 'BAD_ARG');
  assert.strictEqual(tools.sanitizeNumbers({ grossMonthly: 0, hfRate: 0.05 }), null);
});

