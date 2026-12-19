'use strict';
/**
 * 知识库健康状态：覆盖率 / 过期口径 / 待审变更 / 同步进度
 * 供 GET /api/knowledge/status 使用。
 */
const cityStore = require('./cityStore.js');
const coverage = require('./coverage.js');

function daysSince(dateStr, now) {
  if (!dateStr) return 9999;
  const t = Date.parse(String(dateStr) + 'T00:00:00Z');
  if (!t) return 9999;
  return Math.floor(((now || Date.now()) - t) / 86400000);
}

function staleList(now) {
  const out = [];
  for (const key of cityStore.listKeys()) {
    const doc = cityStore.get(key);
    const cur = cityStore.currentAt(key);
    if (!doc || !cur) continue;
    const age = daysSince(cur.effectiveFrom, now);
    if (age > 400) out.push({ cityKey: key, name: doc.name, effectiveFrom: cur.effectiveFrom, ageDays: age });
  }
  return out.sort((a, b) => b.ageDays - a.ageDays);
}

function derivedList() {
  const out = [];
  for (const key of cityStore.listKeys()) {
    const doc = cityStore.get(key);
    const cur = cityStore.currentAt(key);
    if (!doc || !cur) continue;
    const notes = Object.keys(cur.fieldNotes || {}).filter(k => !k.endsWith('Source'));
    if ((cur.derivedFields || []).length || notes.length) {
      out.push(doc.name);
    }
  }
  return out;
}

function build() {
  let sync = {};
  let review = [];
  try { sync = require('../../scripts/sync/diff.js').load(); } catch (e) {}
  try { review = require('../../scripts/sync/publish.js').readReview(); } catch (e) {}

  const keys = Object.keys(sync);
  const failed = keys.filter(k => /failed|stale/.test(sync[k].lastStatus || ''));
  const lastCheckedAt = keys.map(k => sync[k].lastCheckedAt).filter(Boolean).sort().pop() || null;

  return {
    registry: coverage.summary(),
    stale: staleList(),
    derived: derivedList(),
    pendingReview: review.length,
    sync: {
      tracked: keys.length,
      failed: failed.length,
      failedCities: failed.slice(0, 20),
      lastCheckedAt
    }
  };
}

module.exports = { build, staleList, derivedList, daysSince };
