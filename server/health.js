'use strict';
/**
 * 健康自检：启动时校验「数据 + 配置 + 磁盘」三项底座，
 * 不合格就带着明确中文错误退出，避免服务起来后跑出诡异数字。
 * 也供 GET /api/health 使用（运维视角）。
 */

const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');

function checkCities() {
  try {
    const cityStore = require('./rag/cityStore.js');
    const keys = cityStore.listKeys();
    const n = keys.length;
    if (n < 330) return { name: 'cities', ok: false, detail: `城市真源只有 ${n} 个，少于 330` };
    return { name: 'cities', ok: true, detail: `${n} 个城市` };
  } catch (e) {
    return { name: 'cities', ok: false, detail: '读取失败：' + (e.message || e) };
  }
}

function checkBaseline() {
  const file = process.env.EVAL_CASES || path.join(ROOT, 'eval', 'cases.json');
  try {
    const j = JSON.parse(fs.readFileSync(file, 'utf8'));
    const cases = Array.isArray(j) ? j : (j.cases || []);
    // 错误路径用例（kind=bad）本来就没有数值基线，不参与基线完整性校验
    const scored = cases.filter(c => (c.kind || 'single') !== 'bad');
    const withBase = scored.filter(c => Array.isArray(c.baseline) && c.baseline.length);
    if (!cases.length) return { name: 'baseline', ok: false, detail: '用例为空' };
    if (scored.length < 20) return { name: 'baseline', ok: false, detail: `带基线的用例只有 ${scored.length} 条（应 ≥20）` };
    if (withBase.length < scored.length) {
      return { name: 'baseline', ok: false, detail: `${scored.length - withBase.length} 条用例缺基线，先跑 node scripts/eval.js --update` };
    }
    return { name: 'baseline', ok: true, detail: `${withBase.length} 条基线` };
  } catch (e) {
    return { name: 'baseline', ok: false, detail: '缺失或损坏：eval/cases.json' };
  }
}

function checkTargets() {
  try {
    const { buildTargets } = require('./providers.js');
    const targets = buildTargets();
    const usable = (targets || []).filter(t => t && t.apiKey && t.model);
    if (!usable.length) return { name: 'llm', ok: false, detail: '没有可用模型（检查 .env 里的 API Key）' };
    return { name: 'llm', ok: true, detail: usable.map(t => t.provider + ':' + t.model).join(' → ') };
  } catch (e) {
    return { name: 'llm', ok: false, detail: '目标链构建失败：' + (e.message || e) };
  }
}

function checkWritable() {
  const dir = process.env.DATA_DIR || path.join(ROOT, 'data');
  const probe = path.join(dir, '.health-' + process.pid + '.tmp');
  try {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(probe, 'ok');
    fs.unlinkSync(probe);
    return { name: 'storage', ok: true, detail: dir + ' 可写' };
  } catch (e) {
    return { name: 'storage', ok: false, detail: 'data 目录不可写：' + (e.message || e) };
  }
}

const CHECKS = [
  ['cities', checkCities],
  ['baseline', checkBaseline],
  ['llm', checkTargets],
  ['storage', checkWritable]
];

/**
 * @param {object} opts { skip: string[] } 跳过某些检查（测试用）
 */
function run(opts) {
  const skip = new Set((opts && opts.skip) || []);
  const checks = CHECKS
    .filter(item => !skip.has(item[0]))
    .map(item => {
      try { return item[1](); } catch (e) { return { name: item[0], ok: false, detail: String(e && e.message || e) }; }
    });
  const ok = checks.every(c => c.ok);
  return {
    ok,
    checks,
    failed: checks.filter(c => !c.ok).map(c => c.name + ': ' + c.detail),
    uptime: Math.round(process.uptime()),
    node: process.version,
    pid: process.pid
  };
}

/** 启动时调用：不合格直接退出（可被 HEALTH_SKIP=1 绕过，仅用于排障） */
function assertOrExit() {
  if (process.env.HEALTH_SKIP === '1') return null;
  const r = run();
  if (r.ok) return r;
  console.error('[xinsitong-harness] 启动自检未通过：');
  for (const f of r.failed) console.error('  ✖ ' + f);
  console.error('  修正后重试；临时排障可设 HEALTH_SKIP=1 跳过自检');
  process.exit(1);
  return r;
}

module.exports = { run, assertOrExit, checkCities, checkBaseline, checkTargets, checkWritable };
