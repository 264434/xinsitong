'use strict';
/**
 * 发布闸门：把抽出的字段级变更写进 history（追加，不覆盖）
 * 高风险变更（幅度 >30% 或 tier A）只进待审队列，不自动发布。
 */
const fs = require('fs');
const path = require('path');

const DIR = process.env.CITIES_DIR || path.join(__dirname, '..', '..', 'data', 'cities');
const REVIEW = process.env.REVIEW_FILE || path.join(__dirname, '..', '..', 'data', 'pending-review.json');

const ITEMS = ['pension', 'medical', 'unemployment', 'injury', 'maternity'];
const THRESHOLD = 0.3;

function ratio(oldV, newV) {
  if (typeof oldV !== 'number' || typeof newV !== 'number' || oldV === 0) return 0;
  return Math.abs(newV - oldV) / oldV;
}

/**
 * @param {object} doc 城市真源文件对象
 * @param {object} next { effectiveFrom, bases:{pension:{min,max},...}, note }
 * @returns {{published:boolean, pending:boolean, reasons:string[], jump:number}}
 */
function decide(doc, next) {
  const reasons = [];
  const cur = (doc.history || [])[0];
  if (!cur) return { published: false, pending: false, reasons: ['无 history'], jump: 0 };
  if (!next || !next.bases) return { published: false, pending: false, reasons: ['没有可发布的字段'], jump: 0 };

  let jump = 0;
  for (const item of ITEMS) {
    const a = (cur.bases || {})[item];
    const b = next.bases[item];
    if (!a || !b) continue;
    for (const k of ['min', 'max']) {
      const r = ratio(a[k], b[k]);
      if (r > jump) jump = r;
      if (r > THRESHOLD) reasons.push(`${item}.${k} 变动 ${Math.round(r * 100)}% (${a[k]} → ${b[k]})`);
    }
  }
  if (doc.tier === 'A') reasons.push('tier A 城市需人工确认');
  if (!next.effectiveFrom) reasons.push('缺少执行日');

  const pending = reasons.length > 0;
  return { published: !pending, pending, reasons, jump };
}

/** 追加新版本到 history 并落盘 */
function publish(doc, next, meta) {
  const m = meta || {};
  const prev = (doc.history || [])[0];
  const version = {
    year: m.year || (next.effectiveFrom ? Number(String(next.effectiveFrom).slice(0, 4)) : prev.year),
    effectiveFrom: next.effectiveFrom,
    effectiveApprox: !!next.effectiveApprox,
    publishedAt: new Date().toISOString().slice(0, 10),
    bases: Object.assign({}, prev.bases, next.bases),
    rates: prev.rates,
    hfDefault: next.hfDefault != null ? next.hfDefault : prev.hfDefault,
    minWage: next.minWage != null ? next.minWage : prev.minWage,
    avgWage: next.avgWage != null ? next.avgWage : prev.avgWage,
    sources: (prev.sources || []).concat(next.url ? [{ publisher: next.publisher || '', url: next.url, retrievedAt: new Date().toISOString().slice(0, 10) }] : []),
    confidence: m.confidence || 'derived',
    approvedBy: m.approver || null,
    approvedAt: m.approver ? new Date().toISOString().slice(0, 10) : null,
    derivedFields: [],
    fieldNotes: { sync: m.fieldNote || '自动同步抓取，待人工确认后升级为 official' }
  };
  doc.history.unshift(version);
  fs.writeFileSync(path.join(DIR, doc.cityKey + '.json'), JSON.stringify(doc, null, 2) + '\n');
  return version;
}

/** 待审队列：人工确认前不生效 */
function queueReview(doc, next, decision) {
  let list = [];
  try { list = JSON.parse(fs.readFileSync(REVIEW, 'utf8')); } catch (e) { list = []; }
  list.push({
    cityKey: doc.cityKey,
    name: doc.name,
    at: new Date().toISOString().slice(0, 10),
    reasons: decision.reasons,
    jump: decision.jump,
    proposed: next
  });
  fs.mkdirSync(path.dirname(REVIEW), { recursive: true });
  fs.writeFileSync(REVIEW, JSON.stringify(list, null, 2) + '\n');
  return list.length;
}

function readReview() {
  try { return JSON.parse(fs.readFileSync(REVIEW, 'utf8')); } catch (e) { return []; }
}

module.exports = { ITEMS, THRESHOLD, ratio, decide, publish, queueReview, readReview, REVIEW, DIR };
