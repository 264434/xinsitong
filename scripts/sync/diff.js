'use strict';
/**
 * 变更判定：指纹相同 → 只更新检查时间；不同 → 返回变更段落交给抽取
 */
const fs = require('fs');
const path = require('path');

const STATE = path.join(__dirname, '..', '..', 'data', 'sync-state.json');

function load() {
  try { return JSON.parse(fs.readFileSync(STATE, 'utf8')); } catch (e) { return {}; }
}

function save(state) {
  fs.mkdirSync(path.dirname(STATE), { recursive: true });
  fs.writeFileSync(STATE, JSON.stringify(state, null, 2) + '\n');
}

/** 高低峰调度：7-9 月与 1-3 月按日检查，其余 30 天一次 */
function nextCheckAt(now) {
  const d = now || new Date();
  const m = d.getMonth() + 1;
  const peak = (m >= 7 && m <= 9) || (m >= 1 && m <= 3);
  const days = peak ? 1 : 30;
  return new Date(d.getTime() + days * 86400000).toISOString().slice(0, 10);
}

function diffState(state, cityKey, hash, now) {
  const prev = state[cityKey] || {};
  const changed = !prev.lastHash || prev.lastHash !== hash;
  const day = (now || new Date()).toISOString().slice(0, 10);
  const next = {
    lastHash: hash,
    lastCheckedAt: day,
    nextCheckAt: nextCheckAt(now),
    lastChangedAt: changed ? day : prev.lastChangedAt || null,
    lastStatus: changed ? 'changed' : 'unchanged',
    failCount: 0
  };
  return { changed, prev, next };
}

function markFail(state, cityKey, error, now) {
  const prev = state[cityKey] || {};
  const day = (now || new Date()).toISOString().slice(0, 10);
  const failCount = (prev.failCount || 0) + 1;
  return Object.assign({}, state, {
    [cityKey]: Object.assign({}, prev, {
      lastCheckedAt: day,
      nextCheckAt: new Date((now || new Date()).getTime() + (failCount >= 2 ? 3 : 7) * 86400000).toISOString().slice(0, 10),
      lastStatus: (prev.lastHash ? 'stale' : 'failed'),
      failCount,
      error: error || ''
    })
  });
}

/** 到期城市（无记录 / nextCheckAt <= today） */
function dueCities(state, cityKeys, now) {
  const day = (now || new Date()).toISOString().slice(0, 10);
  return cityKeys.filter(k => {
    const s = state[k];
    return !s || !s.nextCheckAt || s.nextCheckAt <= day;
  });
}

module.exports = { STATE, load, save, nextCheckAt, diffState, markFail, dueCities };
