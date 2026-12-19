/**
 * 城市名 → engine CITIES key 的模糊映射
 * 兜底 LLM 把"杭市"或"深"写成不标准 key 的情况。
 */
'use strict';

const engine = require('../../vendor/xinsitong/engine.js');
const cityStore = require('../rag/cityStore.js');

// 每个城市 key 列出常见别名 / 简称 / 拼音首字母
const ALIASES = {
  beijing:    ['北京', '京', 'bj', 'beijing'],
  shanghai:   ['上海', '沪', 'sh', 'shanghai'],
  tianjin:    ['天津', '津', 'tj', 'tianjin'],
  chongqing:  ['重庆', '渝', 'cq', 'chongqing'],
  guangzhou:  ['广州', '穗', 'gz', 'guangzhou', '广东'],
  shenzhen:   ['深圳', '深', 'sz', 'shenzhen'],
  foshan:     ['佛山', 'fs', 'foshan'],
  dongguan:   ['东莞', 'dg', 'dongguan'],
  zhuhai:     ['珠海', 'zh', 'zhuhai'],
  zhongshan:  ['中山', 'zs', 'zhongshan'],
  hangzhou:   ['杭州', '杭', 'hz', 'hangzhou', '浙'],
  ningbo:     ['宁波', 'nb', 'ningbo'],
  wenzhou:    ['温州', 'wz', 'wenzhou'],
  nanjing:    ['南京', '宁', 'nj', 'nanjing'],
  suzhou:     ['苏州', '苏', 'sz2', 'suzhou'],
  wuxi:       ['无锡', 'wx', 'wuxi'],
  changzhou:  ['常州', 'cz', 'changzhou'],
  hefei:      ['合肥', 'hf', 'hefei'],
  wuhan:      ['武汉', '汉', 'wh', 'wuhan'],
  chengdu:    ['成都', '蓉', 'cd', 'chengdu'],
  xian:       ['西安', '镐', 'xa', 'xian'],
  changsha:   ['长沙', 'cs', 'changsha'],
  zhengzhou:  ['郑州', '郑', 'zz', 'zhengzhou'],
  fuzhou:     ['福州', '福', 'fz', 'fuzhou'],
  xiamen:     ['厦门', '厦', 'xm', 'xiamen'],
  qingdao:    ['青岛', 'qd', 'qingdao'],
  dalian:     ['大连', 'dl', 'dalian']
};

function resolveCityKey(input) {
  if (input == null) return null;
  const v = String(input).trim().toLowerCase();
  if (!v) return null;
  // 1) 已是合法 key（engine 或真源）
  if (engine.CITIES[v]) return v;
  for (const key of cityStore.listKeys()) {
    if (key === v) return key;
  }
  // 2) 真源里的中文名/简称精确命中（扩城后新城市只有中文名）
  for (const key of cityStore.listKeys()) {
    const doc = cityStore.get(key);
    if (!doc) continue;
    const name = String(doc.name || '');
    if (v === name.toLowerCase() || v === name.replace(/市$/, '').toLowerCase()) return key;
  }
  // 3) 别名命中
  for (const key of Object.keys(ALIASES)) {
    const list = ALIASES[key];
    for (const a of list) {
      if (a.toLowerCase() === v) return key;
    }
  }
  // 4) 别名包含命中（如"深圳"包含"深"）
  for (const key of Object.keys(ALIASES)) {
    const list = ALIASES[key];
    for (const a of list) {
      const al = a.toLowerCase();
      if (al && v.includes(al)) return key;
    }
  }
  return null;
}

function listCityTable() {
  const out = [];
  const seen = new Set();
  for (const key of cityStore.listKeys()) {
    const doc = cityStore.get(key);
    if (!doc) continue;
    out.push(key + '=' + opencc(doc.name));
    seen.add(key);
  }
  for (const key of Object.keys(engine.CITIES)) {
    if (!seen.has(key)) out.push(key + '=' + engine.CITIES[key].name);
  }
  return out.join(', ');
}

/** 城市表里去掉「市」，省几个字符 */
function opencc(name) {
  return String(name || '').replace(/市$/, '');
}

module.exports = { resolveCityKey, listCityTable, ALIASES };
