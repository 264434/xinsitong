'use strict';
/**
 * 数字核对：模型正文里提到的金额，必须能在「工具结果 / 工具入参」里找到对应值。
 * 目的：抓「工具算对了、正文却写错」这类最难发现的错误（改写、漏改、编造）。
 * 纯规则、零 LLM 调用；只在有工具结果时才启用。
 */

const { estTokens } = require('./context.js');

/** 递归收集所有有限数字 */
function collect(v, out) {
  const acc = out || [];
  if (typeof v === 'number' && Number.isFinite(v)) {
    acc.push(v);
    return acc;
  }
  if (Array.isArray(v)) {
    for (const x of v) collect(x, acc);
    return acc;
  }
  if (v && typeof v === 'object') {
    for (const k of Object.keys(v)) collect(v[k], acc);
  }
  return acc;
}

const MIN_AMOUNT = 1000;      // 小于 1000 的多是比例/倍数/天数，不作为金额核对
const REL_TOL = 0.005;        // 0.5%：允许「约 20653」这种四舍五入
const WAN_REL_TOL = 0.03;     // 3%：「约 2.07 万」这类粗粒度表述
const YEAR_MIN = 1900;
const YEAR_MAX = 2100;

/**
 * 从正文里抽金额
 * @returns {Array<{value:number, wan:boolean, raw:string}>}
 */
function amountsIn(text) {
  const src = String(text || '')
    .replace(/[，,]/g, '')
    .replace(/[¥￥]/g, '')
    .replace(/\s+/g, '');
  const out = [];
  const re = /(\d+(?:\.\d+)?)(万)?/g;
  let m;
  while ((m = re.exec(src))) {
    const wan = !!m[2];
    const raw = Number(m[1]);
    if (!Number.isFinite(raw)) continue;
    const value = wan ? raw * 10000 : raw;
    if (value < MIN_AMOUNT) continue;
    out.push({ value, wan, raw: m[0] });
  }
  return out;
}

function isYear(n) {
  return Number.isInteger(n) && n >= YEAR_MIN && n <= YEAR_MAX;
}

/**
 * 核对一段回答
 * @param {string} text 模型最终正文
 * @param {object} ctx { args, result }
 * @returns {{ok:boolean, skipped?:string, checked:number, mismatches:Array}}
 */
function check(text, ctx) {
  const c = ctx || {};
  if (!c.result) return { ok: true, skipped: '没有工具结果，跳过核对', checked: 0, mismatches: [] };

  const allowed = collect(c.result).concat(collect(c.args));
  const amounts = amountsIn(text);
  const mismatches = [];
  let checked = 0;

  for (const a of amounts) {
    const rel = a.wan ? WAN_REL_TOL : REL_TOL;
    const tol = Math.max(1, a.value * rel);
    const hit = allowed.some(x => Math.abs(x - a.value) <= tol);
    if (hit) { checked++; continue; }
    // 年份不是金额，除非它本来就在结果里
    if (isYear(a.value)) { checked++; continue; }
    mismatches.push({ value: a.value, raw: a.raw, wan: a.wan });
  }

  const uniq = [];
  for (const m of mismatches) {
    if (!uniq.some(u => Math.abs(u.value - m.value) < 1)) uniq.push(m);
  }

  return { ok: uniq.length === 0, checked, mismatches: uniq.slice(0, 3) };
}

/** 给模型看的修正提示（尽量短，省 token） */
function hintText(mismatches, result) {
  const nums = (result ? collect(result) : [])
    .filter(n => n >= MIN_AMOUNT)
    .sort((a, b) => b - a)
    .slice(0, 6)
    .map(n => Math.round(n * 100) / 100);
  const bad = (mismatches || []).map(m => m.raw).join('、');
  return `【数字核对未通过】你正文里的 ${bad} 在工具结果里找不到对应值。`
    + (nums.length ? `本次计算的关键金额：${nums.join('、')}。` : '')
    + '请直接使用工具返回值重写结论，不要自行改动或估算。';
}

module.exports = { check, amountsIn, collect, hintText, MIN_AMOUNT, estTokens };
