'use strict';
/**
 * 生成全国地级市清单 data/city-registry.json（400 城骨架）
 *
 * 来源：Administrative-divisions-of-China（民政部行政区划整理，公开数据集）
 * 作用：把「城市清单」与「城市参数」分开——
 *   - registry 说明全国有哪些城市、是否已覆盖
 *   - data/cities/*.json 只存已核对参数的城
 * 这样 400 城不需要一次性灌满参数，也能被检索/展示/统计覆盖缺口。
 *
 * 用法：node scripts/build-city-registry.js
 */
const fs = require('fs');
const path = require('path');

const BASE = 'https://raw.githubusercontent.com/modood/Administrative-divisions-of-China/master/dist';
const OUT = path.join(__dirname, '..', 'data', 'city-registry.json');
const CITIES_DIR = path.join(__dirname, '..', 'data', 'cities');
const MUNICIPALITIES = new Set(['11', '12', '31', '50']);
const PLACEHOLDERS = new Set(['市辖区', '县', '省直辖县级行政区划', '自治区直辖县级行政区划']);

async function getJson(url) {
  const res = await fetch(url, { headers: { 'User-Agent': 'xinsitong-harness/registry' } });
  if (!res.ok) throw new Error(`${res.status} ${url}`);
  return res.json();
}

function loadCovered() {
  const map = {};
  const short = n => String(n || '').replace(/(市|地区|自治州|盟)$/, '');
  if (!fs.existsSync(CITIES_DIR)) return map;
  for (const f of fs.readdirSync(CITIES_DIR)) {
    if (!f.endsWith('.json')) continue;
    try {
      const doc = JSON.parse(fs.readFileSync(path.join(CITIES_DIR, f), 'utf8'));
      if (doc && doc.cityKey && doc.name) {
        map[doc.name] = doc.cityKey;
        map[short(doc.name)] = doc.cityKey;   // 「江门市」→「江门」、「甘孜藏族自治州」→「甘孜藏族」
        map[doc.name.replace(/市$/, '')] = doc.cityKey;
      }
    } catch (e) {}
  }
  return map;
}

async function main() {
  const [provinces, cities] = await Promise.all([getJson(BASE + '/provinces.json'), getJson(BASE + '/cities.json')]);
  const provName = {};
  for (const p of provinces) provName[p.code] = p.name;

  const covered = loadCovered();
  const rows = [];

  // 直辖市：把省本身当一个城市
  for (const code of MUNICIPALITIES) {
    const name = (provName[code] || '').replace(/市$/, '');
    if (!name) continue;
    rows.push({
      adcode: code + '0000',
      name,
      province: provName[code],
      cityKey: covered[name] || ('cn' + code + '0000'),
      status: covered[name] ? 'official' : 'missing'
    });
  }

  for (const c of cities) {
    if (PLACEHOLDERS.has(c.name)) continue;
    if (MUNICIPALITIES.has(c.provinceCode)) continue; // 已按直辖市处理
    const short = c.name.replace(/市$/, '').replace(/地区$/, '').replace(/自治州$/, '');
    rows.push({
      adcode: c.code + '00',
      name: c.name,
      province: provName[c.provinceCode] || '',
      cityKey: covered[short] || ('cn' + c.code + '00'),
      status: covered[short] ? 'official' : 'missing'
    });
  }

  // 补充：已覆盖但不在清单里的城市（防止漏配）
  const inRegistry = new Set(rows.map(r => r.cityKey));
  for (const [name, key] of Object.entries(covered)) {
    if (!inRegistry.has(key)) {
      rows.push({ adcode: '', name, province: '', cityKey: key, status: 'official', note: '不在行政区划清单，人工确认' });
    }
  }

  rows.sort((a, b) => (a.province || '').localeCompare(b.province || '') || a.name.localeCompare(b.name));
  const coveredCount = rows.filter(r => r.status === 'official').length;
  const out = {
    version: 1,
    generatedAt: new Date().toISOString().slice(0, 10),
    source: BASE + '/cities.json',
    total: rows.length,
    covered: coveredCount,
    coverage: Number((coveredCount / rows.length).toFixed(3)),
    cities: rows
  };
  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  fs.writeFileSync(OUT, JSON.stringify(out, null, 2) + '\n');

  console.log(`[city-registry] 共 ${out.total} 城，已覆盖 ${out.covered}（${(out.coverage * 100).toFixed(1)}%），缺口 ${out.total - out.covered}`);
  const byProv = {};
  for (const r of rows) {
    const p = r.province || '未知';
    byProv[p] = byProv[p] || { total: 0, ok: 0 };
    byProv[p].total++;
    if (r.status === 'official') byProv[p].ok++;
  }
  for (const [p, s] of Object.entries(byProv)) {
    if (s.ok) console.log(`  ${p} ${s.ok}/${s.total}`);
  }
}

main().catch(e => { console.error('[city-registry] 失败：' + e.message); process.exit(1); });
