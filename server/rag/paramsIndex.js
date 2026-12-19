'use strict';
/**
 * 城市政策参数知识库（RAG 索引）
 * 数据源：data/cities/<cityKey>.json（真源，一城一文件，按 effectiveFrom 取版本）
 *        engine.CITIES 仅作真源缺失时的兜底，不再作为主来源
 *
 * 为什么需要它：社保/公积金基数上下限、社平工资这类参数**有权威答案**，
 * 模型不能凭记忆猜，更不该反过来问用户。这里把城市参数做成可检索的文档，
 * 由服务端确定性地注入（或模型按需 lookupParams 查询）。
 *
 * 不引向量库：文档量级 = 城市数（目前 174），关键词 + 城市别名倒排足够。
 */
const engine = require('../../vendor/xinsitong/engine.js');
const { ALIASES } = require('../tools/cityMap.js');
const cityStore = require('./cityStore.js');
const { aliasOf } = require('./coverage.js');

/**
 * 口径过期提示：本地 engine 仍用旧基数时，绝不能假装是官方值。
 * 返回空串表示该城已与官方 2026 口径对齐。
 */
function staleHint(cityKey) {
  const cur = cityStore.currentAt(cityKey);
  if (!cur || cur.confidence !== 'stale' || !cur.officialUpdate) return '';
  const u = cur.officialUpdate;
  return `【⚠️ 口径警告·必须在回答里披露】该城参数尚未升级到官方口径：本次测算用旧基数 ` +
    `${cur.bases.pension.min}-${cur.bases.pension.max}，官方 2026 为 ${u.min}-${u.max}（${u.effectiveFrom} 起` +
    `${u.url ? '，' + u.url : ''}）。回答开头须用一句话说明该差异，不能让用户误以为旧值就是官方值`;
}

/** 参数类意图词：命中才注入城市参数卡，避免无关对话被塞知识 */
const PARAM_WORDS = ['社保', '五险', '公积金', '基数', '最低', '最高', '封顶', '上限', '下限', '缴费', '社平', '平均工资', '最低工资'];

const ITEM_LABEL = { pension: '养老', medical: '医疗', unemployment: '失业', injury: '工伤', maternity: '生育' };

let DOCS = null;

/** 真源一条 history → 索引文档 */
function fromStore(cityKey, doc, cur) {
  const b = cur.bases || {};
  const bases = {};
  for (const [item, r] of Object.entries(b)) {
    if (!r) continue;
    bases[item] = { min: r.min, max: r.max };
  }
  const pen = b.pension || {};
  const hf = b.housingFund || {};
  return {
    cityKey,
    name: doc.name,
    province: doc.province,
    tier: doc.tier,
    socialMinBase: pen.min == null ? null : pen.min,
    socialMaxBase: pen.max == null ? null : pen.max,
    hfMinBase: hf.min == null ? pen.min : hf.min,
    hfMaxBase: hf.max == null ? pen.max : hf.max,
    hfDefault: cur.hfDefault,
    minWage: cur.minWage,
    avgWage: cur.avgWage,
    bases,
    confidence: cur.confidence,
    derivedFields: (cur.derivedFields || []).slice(),
    fieldNotes: cur.fieldNotes || {}
  };
}

function buildDocs() {
  if (DOCS) return DOCS;
  const docs = {};
  // 1) 真源优先（data/cities）
  for (const cityKey of cityStore.listKeys()) {
    const doc = cityStore.get(cityKey);
    const cur = cityStore.currentAt(cityKey);
    if (!doc || !cur) continue;
    docs[cityKey] = fromStore(cityKey, doc, cur);
  }
  // 2) engine 兜底：真源里没有的城市仍可查（防止数据文件缺失时整城失联）
  for (const cityKey of Object.keys(engine.CITIES)) {
    if (docs[cityKey]) continue;
    const c = engine.CITIES[cityKey];
    const bases = {};
    for (const [item, rate] of Object.entries(c.rates || {})) {
      if (rate.minBase == null && rate.maxBase == null) continue;
      bases[item] = {
        min: rate.minBase == null ? c.minBase : rate.minBase,
        max: rate.maxBase == null ? c.maxBase : rate.maxBase
      };
    }
    docs[cityKey] = {
      cityKey,
      name: c.name,
      province: c.province,
      tier: c.tier,
      socialMinBase: c.minBase,
      socialMaxBase: c.maxBase,
      hfMinBase: c.hfMinBase == null ? c.minBase : c.hfMinBase,
      hfMaxBase: c.hfMaxBase == null ? c.maxBase : c.hfMaxBase,
      hfDefault: c.hfDefault,
      minWage: c.minWage,
      avgWage: c.avgWage,
      bases,
      confidence: 'engine',
      derivedFields: [],
      fieldNotes: {}
    };
  }
  DOCS = docs;
  return docs;
}

/**
 * 文本里出现的城市（比 cityMap.resolveCityKey 更严格）：
 * 那个函数为了兜住 LLM 传的碎片 key 会做「包含」匹配，会把「深度思考」判成深圳，
 * 用在检索上会误注入参数卡，所以这里只认整串精确匹配 + 两字以上的中文名/别名。
 */
function findCity(query) {
  const text = String(query || '');
  const lower = text.trim().toLowerCase();
  if (!lower) return null;

  // 1) 整串就是 city key 或别名（lookupParams 传「深圳」「sz」走这条）
  const docs = buildDocs();
  if (docs[lower]) return lower;
  for (const [cityKey, aliases] of Object.entries(ALIASES)) {
    if (aliases.some(a => a.toLowerCase() === lower)) return cityKey;
  }

  // 2) 句子里出现城市中文名（「洛阳市」写法）
  for (const doc of Object.values(docs)) {
    if (doc.name && text.includes(doc.name)) return doc.cityKey;
  }
  // 2.1) 城市简称：洛阳市→洛阳、阿坝藏族羌族自治州→阿坝、湘西土家族苗族自治州→湘西
  for (const doc of Object.values(docs)) {
    const a = aliasOf(doc.name);
    if (a && a.length >= 2 && a !== doc.name && text.includes(a)) return doc.cityKey;
  }
  // 3) 两字以上的中文别名（「深」「京」这类单字留给精确匹配）
  for (const [cityKey, aliases] of Object.entries(ALIASES)) {
    for (const a of aliases) {
      if (a.length >= 2 && /[\u4e00-\u9fff]/.test(a) && text.includes(a)) return cityKey;
    }
  }
  return null;
}

/**
 * 检索城市参数
 * @param {string} query 用户原话
 * @returns {{cityKey:string, doc:object}|null} 同时命中「城市」和「参数意图」才返回
 */
function searchParams(query) {
  const q = String(query || '');
  if (!q) return null;
  if (!PARAM_WORDS.some(w => q.includes(w))) return null;
  const cityKey = findCity(q);
  if (!cityKey) return null;
  const doc = buildDocs()[cityKey];
  return doc ? { cityKey, doc } : null;
}

function fmtBase(min, max) {
  if (min == null) return '未收录';
  const hi = max === Infinity || max == null ? '不设上限' : max + ' 元';
  return `${min} ~ ${hi}`;
}

function pct(v) {
  return Math.round(Number(v || 0) * 100) + '%';
}

/** 派生字段提示：推算值不能当官方值讲 */
function derivedHint(doc) {
  const items = [...new Set([...(doc.derivedFields || []), ...Object.keys(doc.fieldNotes || {})])];
  if (!items.length) return '';
  const label = { rates: '费率', minWage: '最低工资', avgWage: '社平工资', tier: '城市分级', template: '费率模板', medical: '医保基数', medicalMax: '医保上限', housingFundMin: '公积金下限', housingFundMax: '公积金上限' };
  const names = items.map(i => label[i] || i).join('/');
  return `⚠️ 本城 ${items.length} 项参数为派生或待核（${names}），回答里须说明「以当地最新口径为准」，不要当成官方值`;
}

/** 渲染成给模型看的紧凑参数卡（约 120 字） */
function cardText(cityKey) {
  const doc = buildDocs()[cityKey];
  if (!doc) return '';
  const extra = Object.entries(doc.bases)
    .filter(([item]) => item !== 'pension' && item !== 'housingFund')
    .map(([item, b]) => `${ITEM_LABEL[item] || item} ${fmtBase(b.min, b.max)}`)
    .join('；');
  return [
    staleHint(cityKey),
    derivedHint(doc),
    `【城市参数·${doc.name}】cityKey=${doc.cityKey}（调 calcSalary 时原样传这个值，不要自造拼音）`,
    `口径 ${engine.PARAM_VERSION || '2026 年度'}，来源 ${doc.confidence === 'official' ? '官方通告' : '官方通告+派生补全'}`,
    `社保基数 ${fmtBase(doc.socialMinBase, doc.socialMaxBase)}（用户说「按最低基数」时，calcSalary 传 socialBaseMode:"min"，无需再问用户）`,
    extra ? `各险种单独区间：${extra}` : '',
    `公积金基数 ${fmtBase(doc.hfMinBase, doc.hfMaxBase)}，默认比例 ${pct(doc.hfDefault)}`,
    `最低工资 ${doc.minWage == null ? '未收录' : doc.minWage + ' 元'}，社平工资 ${doc.avgWage == null ? '未收录' : doc.avgWage + ' 元'}`
  ].filter(Boolean).join('\n');
}

module.exports = { searchParams, cardText, findCity, buildDocs, PARAM_WORDS };
