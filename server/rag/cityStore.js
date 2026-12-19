'use strict';
/**
 * 城市参数真源读取层
 * 数据：data/cities/<cityKey>.json（一城一文件，history 追加不覆盖）
 * 目的：按「业务日期」取当时生效的口径，而不是只认一个 current 值。
 * 说明：本阶段只建立真源与读取能力，engine 仍用内置 CITIES 计算；
 *       scripts/validate-cities.js 会做「真源 vs engine」漂移对比，避免双源悄悄分叉。
 */
const fs = require('fs');
const path = require('path');

const DEFAULT_DIR = path.join(__dirname, '..', '..', 'data', 'cities');
const SCHEMA_VERSION = 1;

let cache = null;

/** 读取一个目录下所有城市文件（纯函数，方便测试用临时目录） */
function loadDir(dir) {
  const out = {};
  let files = [];
  try {
    files = fs.readdirSync(dir).filter(f => f.endsWith('.json'));
  } catch (e) {
    return out;
  }
  for (const f of files) {
    try {
      const doc = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
      if (doc && doc.cityKey) out[doc.cityKey] = doc;
    } catch (e) {
      // 坏文件不阻断整体加载，校验脚本会把它揪出来
      out['__bad__' + f] = { cityKey: '__bad__', file: f, error: String(e.message || e) };
    }
  }
  return out;
}

function loadAll() {
  if (!cache) cache = loadDir(DEFAULT_DIR);
  return cache;
}

function reload() {
  cache = null;
  return loadAll();
}

function get(cityKey) {
  return loadAll()[cityKey] || null;
}

function listKeys() {
  return Object.keys(loadAll()).filter(k => !k.startsWith('__bad__')).sort();
}

/**
 * 从一份城市文档里按日期挑版本（纯函数，便于测试）
 * effectiveFrom <= date 的最新一条；早于第一版返回 null
 */
function pickAt(doc, date) {
  if (!doc || !Array.isArray(doc.history) || !doc.history.length) return null;
  const at = date ? new Date(date).getTime() : Date.now();
  if (Number.isNaN(at)) return null;
  const hit = doc.history
    .filter(h => h && h.effectiveFrom && new Date(h.effectiveFrom).getTime() <= at)
    .sort((a, b) => new Date(b.effectiveFrom).getTime() - new Date(a.effectiveFrom).getTime())[0];
  return hit || null;
}

/**
 * 按业务日期取生效版本：effectiveFrom <= date 的最新一条
 * 找不到（比如问 2019 年的工资）返回 null，由调用方决定降级方式
 */
function currentAt(cityKey, date) {
  return pickAt(get(cityKey), date);
}

/** 版本年龄（天），用于 stale 判断 */
function ageDays(cityKey, date) {
  const cur = currentAt(cityKey, date);
  if (!cur) return null;
  const at = date ? new Date(date).getTime() : Date.now();
  return Math.floor((at - new Date(cur.effectiveFrom).getTime()) / 86400000);
}

/**
 * 知识库健康度：stale 城市（口径超过 400 天没更新）最危险——会拿旧数字算钱
 */
function status(date) {
  const keys = listKeys();
  const stale = [];
  for (const k of keys) {
    const d = ageDays(k, date);
    if (d == null) stale.push({ cityKey: k, reason: 'no-effective-version' });
    else if (d > 400) stale.push({ cityKey: k, ageDays: d, effectiveFrom: (currentAt(k, date) || {}).effectiveFrom });
  }
  return { cities: keys.length, stale, schemaVersion: SCHEMA_VERSION };
}

module.exports = { DEFAULT_DIR, SCHEMA_VERSION, loadDir, loadAll, reload, get, listKeys, pickAt, currentAt, ageDays, status };
