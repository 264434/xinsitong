'use strict';
/**
 * 城市参数校验闸门
 * 数据错误会直接影响用户谈 offer，所以这里把「能自动判死的」都判死：
 * - 字段完整性、日期与版本顺序
 * - 基数区间（min>0、max>=min、最低工资<=社保下限）
 * - 比例范围（公积金 5%~12%，各险种费率 0~30%）
 * - 同比波动（相邻版本任一基数变动 >30% 必须人工标注 allowJump）
 * - 与 engine 内置口径漂移（防止双源悄悄分叉）
 *
 * 用法：
 *   node scripts/validate-cities.js               全量校验（有 error 时退出码 1）
 *   node scripts/validate-cities.js --no-compare  跳过与 engine 的对比
 *   node scripts/validate-cities.js --json        机器可读输出
 */
const path = require('path');
const engine = require('../vendor/xinsitong/engine.js');
const store = require('../server/rag/cityStore.js');

const LIMITS = {
  hfRate: [0.05, 0.12],
  itemRate: [0, 0.3],
  jump: 0.3,
  futureDays: 366,
  staleDays: 400
};

const ITEMS = ['pension', 'medical', 'unemployment', 'injury', 'maternity', 'housingFund'];
const RATE_ITEMS = ['pension', 'medical', 'unemployment', 'injury', 'maternity'];

function day(ms) {
  return Math.floor(ms / 86400000);
}

function parseDate(s) {
  if (!s) return NaN;
  const t = new Date(s).getTime();
  return Number.isNaN(t) ? NaN : t;
}

function pctChange(prev, next) {
  if (prev == null || next == null || prev === 0) return 0;
  return (next - prev) / prev;
}

/** engine 内置口径归一化成与 history.bases 相同的形状（Infinity → null） */
function engineSnapshot(cityKey) {
  const c = engine.CITIES[cityKey];
  if (!c) return null;
  const r = c.rates || {};
  const pick = (item) => {
    const rate = r[item] || {};
    const min = rate.minBase == null ? c.minBase : rate.minBase;
    const max = rate.maxBase == null ? c.maxBase : rate.maxBase;
    return { min, max: max === Infinity ? null : max };
  };
  return {
    bases: {
      pension: { min: c.minBase, max: c.maxBase },
      medical: pick('medical'),
      unemployment: pick('unemployment'),
      injury: pick('injury'),
      maternity: pick('maternity'),
      housingFund: {
        min: c.hfMinBase == null ? c.minBase : c.hfMinBase,
        max: c.hfMaxBase == null ? c.maxBase : c.hfMaxBase
      }
    },
    hfDefault: c.hfDefault,
    minWage: c.minWage,
    avgWage: c.avgWage
  };
}

function sameRange(a, b) {
  const norm = v => (v == null || v === Infinity ? null : Number(v));
  return norm(a && a.min) === norm(b && b.min) && norm(a && a.max) === norm(b && b.max);
}

/**
 * 校验单个城市文件
 * @param {object} doc
 * @param {object} opts { compareEngine:boolean, today:Date }
 * @returns {{cityKey:string, errors:string[], warnings:string[]}}
 */
function validateDoc(doc, opts = {}) {
  const errors = [];
  const warnings = [];
  const today = opts.today ? new Date(opts.today) : new Date();
  const cityKey = (doc && doc.cityKey) || '(unknown)';

  if (!doc || typeof doc !== 'object') {
    return { cityKey, errors: ['文件不是合法 JSON 对象'], warnings };
  }
  for (const f of ['cityKey', 'name', 'province', 'tier']) {
    if (!doc[f]) errors.push(`缺少字段 ${f}`);
  }
  if (doc.schemaVersion !== store.SCHEMA_VERSION) {
    errors.push(`schemaVersion=${doc.schemaVersion}，期望 ${store.SCHEMA_VERSION}`);
  }
  if (!Array.isArray(doc.history) || !doc.history.length) {
    errors.push('history 为空');
    return { cityKey, errors, warnings };
  }

  const versions = doc.history.slice();
  let prevTime = -Infinity;
  const seenYear = new Set();

  versions.forEach((h, i) => {
    const tag = `history[${i}]`;
    const t = parseDate(h.effectiveFrom);
    if (Number.isNaN(t)) {
      errors.push(`${tag} effectiveFrom 非法：${h.effectiveFrom}`);
    } else {
      if (t <= prevTime) errors.push(`${tag} effectiveFrom 未严格递增：${h.effectiveFrom}`);
      prevTime = t;
      if (day(t - today.getTime()) > LIMITS.futureDays) {
        errors.push(`${tag} effectiveFrom 超前今天超过 ${LIMITS.futureDays} 天`);
      }
    }
    if (!Number.isInteger(h.year)) errors.push(`${tag} year 必须是整数`);
    if (seenYear.has(h.year)) errors.push(`${tag} year=${h.year} 重复，同一年的调整应合并为一条`);
    seenYear.add(h.year);

    const bases = h.bases || {};
    for (const item of ITEMS) {
      const b = bases[item];
      if (!b) {
        errors.push(`${tag} 缺少 bases.${item}`);
        continue;
      }
      if (!(Number(b.min) > 0)) errors.push(`${tag} bases.${item}.min 必须 > 0（当前 ${b.min}）`);
      if (b.max != null && !(Number(b.max) >= Number(b.min))) {
        errors.push(`${tag} bases.${item} 区间倒挂：min=${b.min} > max=${b.max}`);
      }
    }

    const pensionMin = bases.pension && Number(bases.pension.min);
    if (Number(h.minWage) <= 0) errors.push(`${tag} minWage 必须 > 0`);
    if (pensionMin && Number(h.minWage) > pensionMin) {
      errors.push(`${tag} 最低工资 ${h.minWage} 高于社保下限 ${pensionMin}，逻辑不成立`);
    }
    if (!(Number(h.avgWage) > 0)) errors.push(`${tag} avgWage 必须 > 0`);

    const hf = Number(h.hfDefault);
    if (!(hf >= LIMITS.hfRate[0] && hf <= LIMITS.hfRate[1])) {
      errors.push(`${tag} hfDefault=${h.hfDefault} 超出 ${LIMITS.hfRate[0]}~${LIMITS.hfRate[1]}`);
    }

    for (const item of RATE_ITEMS) {
      const r = (h.rates || {})[item];
      if (!r) {
        warnings.push(`${tag} 缺少 rates.${item}`);
        continue;
      }
      for (const side of ['personal', 'employer']) {
        const v = Number(r[side]);
        if (!(v >= LIMITS.itemRate[0] && v <= LIMITS.itemRate[1])) {
          errors.push(`${tag} rates.${item}.${side}=${r[side]} 超出 ${LIMITS.itemRate[0]}~${LIMITS.itemRate[1]}`);
        }
      }
    }

    if (!Array.isArray(h.sources) || !h.sources.length) {
      errors.push(`${tag} 缺少 sources（新增参数必须有出处）`);
    } else {
      if (!h.sources.some(s => s && s.publisher)) errors.push(`${tag} sources 缺少 publisher`);
      if (h.sources.every(s => !s || !s.url)) warnings.push(`${tag} sources 没有原始 URL，待补`);
    }
    if (h.effectiveApprox) warnings.push(`${tag} effectiveFrom 为近似值（effectiveApprox），需按城校正执行日`);
    if (h.confidence === 'stale') {
      const up = h.officialUpdate || {};
      warnings.push(
        `${tag} 本地数值未升级到官方口径：官方 ${up.min}-${up.max}（${up.effectiveFrom || '执行日未知'}）` +
        (up.url ? `，见 ${up.url}` : '')
      );
    } else if (doc.tier === 'A' && h.confidence !== 'official') {
      warnings.push(`${tag} tier A 城市但 confidence=${h.confidence}`);
    }
    if (h.confidence === 'official' && !h.approvedBy) {
      warnings.push(`${tag} official 口径还没有 approvedBy（人工确认记录）`);
    }
  });

  // 同比波动：相邻版本任一基数变化超过阈值必须显式 allowJump
  for (let i = 1; i < versions.length; i++) {
    const prev = versions[i - 1];
    const next = versions[i];
    if (!prev.bases || !next.bases) continue;
    for (const item of ITEMS) {
      const a = prev.bases[item];
      const b = next.bases[item];
      if (!a || !b) continue;
      for (const side of ['min', 'max']) {
        if (a[side] == null || b[side] == null) continue;
        const ch = pctChange(Number(a[side]), Number(b[side]));
        if (Math.abs(ch) > LIMITS.jump && !next.allowJump) {
          errors.push(
            `bases.${item}.${side} 同比变动 ${(ch * 100).toFixed(1)}% 超过 ${LIMITS.jump * 100}%` +
            `（${a[side]} → ${b[side]}，确认无误请在该版本加 "allowJump": true）`
          );
        }
      }
    }
  }

  // 与 engine 漂移对比（只比最新版本）
  if (opts.compareEngine !== false && engine.CITIES[cityKey]) {
    const snap = engineSnapshot(cityKey);
    const latest = versions[versions.length - 1];
    for (const item of ITEMS) {
      if (!latest.bases || !latest.bases[item]) continue;
      if (!sameRange(latest.bases[item], snap.bases[item])) {
        errors.push(
          `与 engine 口径不一致 bases.${item}：json=${JSON.stringify(latest.bases[item])} engine=${JSON.stringify(snap.bases[item])}`
        );
      }
    }
    if (Number(latest.hfDefault) !== Number(snap.hfDefault)) {
      errors.push(`与 engine 口径不一致 hfDefault：json=${latest.hfDefault} engine=${snap.hfDefault}`);
    }
    if (Number(latest.minWage) !== Number(snap.minWage)) {
      errors.push(`与 engine 口径不一致 minWage：json=${latest.minWage} engine=${snap.minWage}`);
    }
    if (Number(latest.avgWage) !== Number(snap.avgWage)) {
      errors.push(`与 engine 口径不一致 avgWage：json=${latest.avgWage} engine=${snap.avgWage}`);
    }
  }

  // 过期提醒
  const latestTime = parseDate(versions[versions.length - 1].effectiveFrom);
  if (!Number.isNaN(latestTime) && day(today.getTime() - latestTime) > LIMITS.staleDays) {
    warnings.push(`最近一次口径已生效 ${day(today.getTime() - latestTime)} 天，可能已过期，请核对官方通告`);
  }

  return { cityKey, errors, warnings };
}

/** 全量校验（默认目录），返回汇总 */
function validateAll(opts = {}) {
  // 与运行时保持一致：先把真源同步进 engine，再做一致性对比
  if (opts.sync !== false) require('../server/rag/engineSync.js').apply();
  const dir = opts.dir || store.DEFAULT_DIR;
  const docs = store.loadDir(dir);
  const results = [];
  for (const [key, doc] of Object.entries(docs)) {
    if (key.startsWith('__bad__')) {
      results.push({ cityKey: key, errors: [`文件解析失败：${doc.file} ${doc.error}`], warnings: [] });
      continue;
    }
    results.push(validateDoc(doc, opts));
  }
  const errors = results.reduce((a, r) => a + r.errors.length, 0);
  const warnings = results.reduce((a, r) => a + r.warnings.length, 0);
  const staleCities = results
    .filter(r => (r.warnings || []).some(w => w.includes('未升级到官方口径')))
    .map(r => r.cityKey);
  return { dir, cities: results.length, errors, warnings, staleCities, results };
}

function main() {
  const args = process.argv.slice(2);
  const opts = { compareEngine: !args.includes('--no-compare') };
  const startedAt = Date.now();
  const summary = validateAll(opts);

  if (args.includes('--json')) {
    console.log(JSON.stringify(summary, null, 2));
  } else {
    for (const r of summary.results) {
      const mark = r.errors.length ? '✗' : (r.warnings.length ? '!' : '✓');
      console.log(`${mark} ${r.cityKey}`);
      for (const e of r.errors) console.log(`    ERROR  ${e}`);
      for (const w of r.warnings.slice(0, 3)) console.log(`    WARN   ${w}`);
      if (r.warnings.length > 3) console.log(`    WARN   …另有 ${r.warnings.length - 3} 条`);
    }
    console.log(`\n[validate-cities] ${summary.cities} 城 / 错误 ${summary.errors} / 警告 ${summary.warnings} / ${Date.now() - startedAt}ms`);
    if (summary.staleCities.length) {
      console.log(`[validate-cities] 待升级到官方口径 ${summary.staleCities.length} 城：${summary.staleCities.join(', ')}`);
    }
    console.log(`[validate-cities] 目录 ${path.relative(process.cwd(), summary.dir)}`);
  }

  if (summary.errors) process.exitCode = 1;
}

if (require.main === module) main();

module.exports = { validateDoc, validateAll, engineSnapshot, LIMITS, ITEMS };
