'use strict';
/**
 * 让计算内核 engine 消费真源 data/cities，消除「一份数据两处存」。
 * 做法：启动/首次调用时把真源当前生效口径覆盖到 engine.CITIES（幂等）。
 * 注意：只覆盖参数，不改计算逻辑；vendor 文件本身不动。
 */
const engine = require('../../vendor/xinsitong/engine.js');
const cityStore = require('./cityStore.js');

let applied = false;

function toEngineMax(v) {
  return v == null ? Infinity : v;
}

function apply() {
  if (applied) return false;
  for (const key of cityStore.listKeys()) {
    const doc = cityStore.get(key);
    const cur = cityStore.currentAt(key);
    if (!doc || !cur) continue;
    let c = engine.CITIES[key];
    // 扩城：真源里有、engine 里没有的城市，按 engine 的城市结构现场创建
    if (!c) {
      c = engine.CITIES[key] = {
        province: doc.province,
        tier: doc.tier || 'C',
        name: doc.name,
        rates: JSON.parse(JSON.stringify(cur.rates || {}))
      };
    }
    const b = cur.bases || {};
    if (b.pension) {
      c.minBase = b.pension.min;
      c.maxBase = toEngineMax(b.pension.max);
    }
    if (b.housingFund) {
      c.hfMinBase = b.housingFund.min;
      c.hfMaxBase = toEngineMax(b.housingFund.max);
    }
    if (cur.hfDefault != null) c.hfDefault = cur.hfDefault;
    if (cur.minWage != null) c.minWage = cur.minWage;
    if (cur.avgWage != null) c.avgWage = cur.avgWage;
    if (!c.rates) c.rates = {};
    for (const item of ['medical', 'unemployment', 'injury', 'maternity']) {
      const src = b[item];
      if (!src) continue;
      if (!c.rates[item]) c.rates[item] = { personal: 0, employer: 0 };
      c.rates[item].minBase = src.min;
      c.rates[item].maxBase = toEngineMax(src.max);
    }
  }
  applied = true;
  return true;
}

/** 测试用：把 CITIES 恢复成 engine 原始值（重新 require 缓存不可靠，故从 snapshot 还原） */
const SNAPSHOT = JSON.parse(JSON.stringify(engine.CITIES));
function restore() {
  for (const [key, snap] of Object.entries(SNAPSHOT)) {
    Object.assign(engine.CITIES[key], snap);
  }
  applied = false;
}

module.exports = { apply, restore };
