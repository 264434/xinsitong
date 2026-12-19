'use strict';
/**
 * 城市覆盖率与省级回退
 * - registry：全国地级市清单 + 是否已收录参数
 * - province-policy：省级社保口径（只含养老/失业/工伤）
 * 用途：未收录城市不再只能回答「不支持」，而是给出省级可参考基数 + 明确缺失项。
 */
const fs = require('fs');
const path = require('path');

const REG_PATH = path.join(__dirname, '..', '..', 'data', 'city-registry.json');
const PROV_PATH = path.join(__dirname, '..', '..', 'data', 'province-policy.json');

let regCache = null;
let provCache = null;

function registry() {
  if (regCache) return regCache;
  try {
    regCache = JSON.parse(fs.readFileSync(REG_PATH, 'utf8'));
  } catch (e) {
    regCache = { version: 0, total: 0, covered: 0, coverage: 0, cities: [] };
  }
  return regCache;
}

function provincePolicy() {
  if (provCache) return provCache;
  try {
    provCache = JSON.parse(fs.readFileSync(PROV_PATH, 'utf8'));
  } catch (e) {
    provCache = { version: 0, fields: [], provinces: [] };
  }
  return provCache;
}

function shortName(n) {
  return String(n || '').replace(/(市|地区|自治州|盟|特别行政区)$/, '');
}

// 「阿坝藏族羌族自治州」→「阿坝」，「湘西土家族苗族自治州」→「湘西」
const ETHNIC = /(藏族|羌族|苗族|彝族|土家族|壮族|回族|蒙古族|朝鲜族|白族|傣族|哈尼族|傈僳族|布依族|侗族|瑶族|景颇族|拉祜族|纳西族|水族|仡佬族|畲族|黎族|维吾尔族|哈萨克族|柯尔克孜族|锡伯族|达斡尔族|满族|毛南族|仫佬族|京族|撒拉族|东乡族|保安族|裕固族|土族|普米族|怒族|独龙族|德昂族|阿昌族|基诺族|布朗族|门巴族|珞巴族)/;
function aliasOf(name) {
  const s = shortName(name);
  const i = s.search(ETHNIC);
  return i > 0 ? s.slice(0, i) : s;
}

function provinceOfCity(row) {
  const list = provincePolicy().provinces;
  return list.find(p => p.name === row.province)
    || list.find(p => row.adcode && String(row.adcode).slice(0, 2) === p.code)
    || null;
}

/**
 * 查询一个城市（key 或中文名）的覆盖情况
 * status: official（有完整参数）/ partial（有省级社保口径可参考）/ missing
 */
function lookup(query) {
  if (!query) return null;
  const reg = registry();
  const q = String(query).trim();
  const s = shortName(q);
  const row = reg.cities.find(c => c.cityKey === q)
    || reg.cities.find(c => shortName(c.name) === s)
    || reg.cities.find(c => aliasOf(c.name) === s)
    || reg.cities.find(c => c.name === q)
    // 自治州简称：「阿坝」→「阿坝藏族羌族自治州」
    || reg.cities.find(c => shortName(c.name).startsWith(s));
  if (!row) return null;
  const prov = provinceOfCity(row);
  const status = row.status === 'official' ? 'official' : (prov ? 'partial' : 'missing');
  return {
    cityKey: row.cityKey,
    name: row.name,
    province: row.province,
    status,
    provincePolicy: prov ? {
      min: prov.min,
      max: prov.max,
      effectiveFrom: prov.effectiveFrom,
      url: prov.url,
      fields: provincePolicy().fields
    } : null
  };
}

/** 覆盖率汇总：整体 + 分省 */
function summary() {
  const reg = registry();
  const byProvince = {};
  for (const c of reg.cities) {
    const p = c.province || '未知';
    byProvince[p] = byProvince[p] || { province: p, total: 0, covered: 0, hasProvincePolicy: false };
    byProvince[p].total++;
    if (c.status === 'official') byProvince[p].covered++;
  }
  for (const p of provincePolicy().provinces) {
    if (byProvince[p.name]) byProvince[p.name].hasProvincePolicy = true;
  }
  return {
    total: reg.total,
    covered: reg.covered,
    missing: reg.total - reg.covered,
    coverage: reg.coverage,
    generatedAt: reg.generatedAt,
    byProvince: Object.values(byProvince).sort((a, b) => b.total - a.total)
  };
}

/**
 * 待采集队列：按省分组，同省可共用一份省级通告先拿社保口径
 * 优先级：已有同省样本（可复用校验模板）> 有省级通告 > 其他
 */
function collectionQueue() {
  const reg = registry();
  const groups = {};
  for (const c of reg.cities) {
    if (c.status === 'official') continue;
    const p = c.province || '未知';
    groups[p] = groups[p] || { province: p, cities: [], provincePolicy: null, template: null };
    groups[p].cities.push({ cityKey: c.cityKey, name: c.name, adcode: c.adcode });
  }
  for (const g of Object.values(groups)) {
    const prov = provincePolicy().provinces.find(p => p.name === g.province);
    if (prov) g.provincePolicy = { min: prov.min, max: prov.max, url: prov.url };
    const tmpl = reg.cities.find(c => c.province === g.province && c.status === 'official');
    if (tmpl) g.template = { cityKey: tmpl.cityKey, name: tmpl.name };
  }
  return Object.values(groups)
    .map(g => Object.assign(g, {
      count: g.cities.length,
      priority: g.template ? 1 : (g.provincePolicy ? 2 : 3)
    }))
    .sort((a, b) => a.priority - b.priority || b.count - a.count);
}

/** 从一句话里找城市（按名称长度降序，避免「吉林」吃掉「吉林市」） */
function findCityInText(text) {
  const s = String(text || '');
  if (!s) return null;
  const reg = registry();
  const names = reg.cities
    .map(c => ({ row: c, label: aliasOf(c.name) }))
    .filter(x => x.label && x.label.length >= 2 && s.includes(x.label))
    .sort((a, b) => b.label.length - a.label.length);
  if (!names.length) return null;
  return lookup(names[0].row.cityKey);
}

/**
 * 未收录城市的降级参数卡：给省级可参考口径，并明确缺什么、去哪看
 */
function partialCard(hit, neighbors) {
  if (!hit) return '';
  const lines = [`【城市参数·${hit.name}（尚未收录完整参数）】`];
  if (hit.provincePolicy) {
    const p = hit.provincePolicy;
    lines.push(
      `可参考省级社保口径：养老/失业/工伤 ${p.min}-${p.max}（${p.effectiveFrom} 起，${hit.province}）`
    );
    lines.push(`来源：${p.url}`);
  } else {
    lines.push(`该省尚未建立省级口径，无法给出参考基数`);
  }
  lines.push(`缺失项：医疗、生育、公积金基数（由${hit.name}市级部门单独公布，不能从省级继承）`);
  if (neighbors && neighbors.length) {
    lines.push(`已收录的邻近城市：${neighbors.join('、')}，如需精确到手工资可先按这些城市测算`);
  }
  lines.push('回答时必须说明：这不是该市完整测算，医保/公积金缺失；不要编造市级数字');
  return lines.join('\n');
}

/** 同省已收录城市名，用于「可先参考哪些城市」 */
function neighborsOf(province, limit) {
  const reg = registry();
  return reg.cities
    .filter(c => c.province === province && c.status === 'official')
    .map(c => shortName(c.name))
    .slice(0, limit || 4);
}

module.exports = {
  registry, provincePolicy, lookup, summary, collectionQueue, shortName, aliasOf,
  findCityInText, partialCard, neighborsOf
};
