'use strict';
/**
 * 业务结果 store：把「用户问了什么 + 算出什么」落成清单，需要时注入上下文
 *
 * 为什么需要：同一个用户会反复问「刚才那个再算一次」「我在昆明算过多少」，
 * 但滚动窗口只保留 4 轮，再往前的事实就丢了。这里用追加式 JSONL 保存
 * 结构化结果（不是原文），检索时按「城市 + 意图词」命中，注入成几行清单。
 *
 * 存储：data/results/YYYY-MM-DD.jsonl（一天一文件，追加写入，不重写历史）
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const DIR = process.env.RESULT_STORE_DIR
  ? path.resolve(process.env.RESULT_STORE_DIR)
  : path.join(__dirname, '..', '..', 'data', 'results');
const KEEP_DAYS = 7;

// 命中这些词才注入历史清单，避免每轮都往上下文里塞东西
const RECALL_WORDS = /(上次|之前|刚才|刚刚|再算|重算|又算|对比|比较|历史|记录|清单|算过|问过|涨了|降了|调了|改成|换成)/;

const today = () => new Date().toISOString().slice(0, 10);

function fileOf(day) {
  return path.join(DIR, (day || today()) + '.jsonl');
}

function append(rec) {
  const r = Object.assign({ id: 'r_' + Date.now().toString(36) + crypto.randomBytes(2).toString('hex'), at: new Date().toISOString() }, rec || {});
  fs.mkdirSync(DIR, { recursive: true });
  fs.appendFileSync(fileOf(), JSON.stringify(r) + '\n');
  return r;
}

/** 读最近 N 天的记录（新的在前） */
function readRecent(days) {
  const n = days || KEEP_DAYS;
  const out = [];
  for (let i = 0; i < n; i++) {
    const d = new Date(Date.now() - i * 86400000).toISOString().slice(0, 10);
    const f = fileOf(d);
    if (!fs.existsSync(f)) continue;
    for (const line of fs.readFileSync(f, 'utf8').split(/\r?\n/)) {
      const t = line.trim();
      if (!t) continue;
      try { out.push(JSON.parse(t)); } catch (e) {}
    }
  }
  return out.reverse();
}

/** 同城最近记录 */
function byCity(cityKey, limit) {
  if (!cityKey) return [];
  return readRecent().filter(r => r.cityKey === cityKey).slice(0, limit || 3);
}

/**
 * 检索：命中回忆词 → 最近若干条；指定城市 → 该城最近几条；都不命中返回空（不注入）
 */
function search(o) {
  const opt = o || {};
  const text = String(opt.text || '');
  const all = readRecent();
  const limit = opt.limit || 5;
  const hits = [];
  if (opt.cityKey) hits.push(...all.filter(r => r.cityKey === opt.cityKey).slice(0, 3));
  if (RECALL_WORDS.test(text)) {
    for (const r of all.slice(0, limit)) if (!hits.some(h => h.id === r.id)) hits.push(r);
  }
  return hits.slice(0, limit);
}

const MODE = { min: '按最低基数', max: '按最高基数', actual: '按实际工资' };
const num = v => (typeof v === 'number' ? v.toFixed(2).replace(/\.00$/, '') : '—');

/** 渲染成给模型看的紧凑清单（每条一行） */
function renderList(records) {
  if (!records || !records.length) return '';
  const lines = records.map((r, i) => {
    if (r.asked && !r.firstMonthNet) {
      return `${i + 1}) ${String(r.at).slice(0, 10)} ${r.cityName || r.cityKey || ''} 月薪 ${num(r.grossMonthly)} → 当时信息不足，追问过用户`;
    }
    return `${i + 1}) ${String(r.at).slice(0, 10)} ${r.cityName || r.cityKey}（${r.cityKey || '未定'}）月薪 ${num(r.grossMonthly)} ${MODE[r.socialBaseMode] || ''}` +
      `${r.hfRate != null ? ' 公积金' + Math.round(r.hfRate * 100) + '%' : ''}` +
      ` → 首月实发 ${num(r.firstMonthNet)} / 全年均 ${num(r.avgNet)}` +
      `${r.baseUsed ? '（基数 ' + num(r.baseUsed) + '）' : ''}`;
  });
  return ['【历史测算结果清单（本地业务库，可直接引用）】'].concat(lines).join('\n');
}

/** 一句话提示：有历史时告诉模型「可以引用，不要重复提问」 */
function hint(text, cityKey) {
  const recs = search({ text, cityKey });
  if (!recs.length) return '';
  return renderList(recs) + '\n引用这些结果时说明「根据此前记录」，若用户要新口径请直接重算覆盖。';
}

function list(o) {
  const opt = o || {};
  let recs = readRecent(opt.days || KEEP_DAYS);
  if (opt.cityKey) recs = recs.filter(r => r.cityKey === opt.cityKey);
  return recs.slice(0, opt.limit || 50);
}

module.exports = { DIR, RECALL_WORDS, append, readRecent, byCity, search, renderList, hint, list, fileOf };
