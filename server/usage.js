'use strict';
/**
 * 用量落盘：每个 run 追加一行到 data/usage/YYYY-MM-DD.jsonl，重启不丢。
 *
 * 只记「一次问答花了多少」，不记对话内容（内容在 threads 里）。
 * 聚合逻辑放在本文件，脚本 scripts/usage-report.js 只负责展示。
 */

const fs = require('fs');
const path = require('path');

const DIR = process.env.USAGE_DIR || path.join(__dirname, '..', 'data', 'usage');

/** 本地时区的日期串（按天分文件，和用户看到的日报一致） */
function dayOf(ts) {
  const d = new Date(ts || Date.now());
  const p = n => String(n).padStart(2, '0');
  return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate());
}

function fileOf(day) {
  return path.join(DIR, day + '.jsonl');
}

/** 追加一条用量；返回 { day, file } */
function append(entry) {
  const at = entry && entry.at ? entry.at : Date.now();
  const day = dayOf(at);
  const row = Object.assign({
    at: new Date(at).toISOString(),
    day,
    runId: '',
    threadId: '',
    promptTokens: 0,
    completionTokens: 0,
    tokens: 0,
    calls: 0,
    rounds: 0,
    retries: 0,
    rateLimited: 0,
    ms: 0,
    model: ''
  }, entry, { day });
  row.tokens = (row.promptTokens || 0) + (row.completionTokens || 0);
  try {
    fs.mkdirSync(DIR, { recursive: true });
    fs.appendFileSync(fileOf(day), JSON.stringify(row) + '\n');
  } catch (e) {
    // 落盘失败不影响问答主流程
    console.error('[usage] 写入失败：' + (e && e.message || e));
  }
  return { day, file: fileOf(day) };
}

/** 读某一天的记录；坏行跳过，不让一条脏数据毁掉整份报表 */
function read(day) {
  const f = fileOf(day);
  let raw = '';
  try {
    raw = fs.readFileSync(f, 'utf8');
  } catch (e) {
    return [];
  }
  const out = [];
  for (const line of raw.split(/\r?\n/)) {
    if (!line.trim()) continue;
    try { out.push(JSON.parse(line)); } catch (e) { /* 跳过坏行 */ }
  }
  return out;
}

/** 有数据的日期列表（升序） */
function listDays() {
  try {
    return fs.readdirSync(DIR)
      .filter(f => /^\d{4}-\d{2}-\d{2}\.jsonl$/.test(f))
      .map(f => f.slice(0, 10))
      .sort();
  } catch (e) {
    return [];
  }
}

/**
 * 聚合：一次算清调用数 / 429 / 平均耗时 / token / 估算成本。
 * prices：{ input, output } 单位「元 / 千 token」；不配就不算成本。
 */
function aggregate(entries, prices) {
  const rows = Array.isArray(entries) ? entries : [];
  const p = prices || {};
  const sum = k => rows.reduce((a, x) => a + (Number(x[k]) || 0), 0);
  const runs = rows.length;
  const promptTokens = sum('promptTokens');
  const completionTokens = sum('completionTokens');
  const ms = sum('ms');
  const priced = Number(p.input) > 0 || Number(p.output) > 0;
  return {
    runs,
    calls: sum('calls'),
    retries: sum('retries'),
    rateLimited: sum('rateLimited'),
    rounds: sum('rounds'),
    promptTokens,
    completionTokens,
    tokens: promptTokens + completionTokens,
    avgMs: runs ? Math.round(ms / runs) : 0,
    totalMs: ms,
    cost: priced
      ? Math.round((promptTokens / 1000 * Number(p.input || 0) + completionTokens / 1000 * Number(p.output || 0)) * 10000) / 10000
      : null
  };
}

/** 最近 days 天的逐日聚合（含没有记录的日期则跳过） */
function report(days, prices) {
  const n = Number(days) || 7;
  const all = listDays();
  const pick = n > 0 ? all.slice(-n) : all;
  return pick.map(day => {
    const rows = read(day);
    return Object.assign({ day, rows: rows.length }, aggregate(rows, prices));
  });
}

module.exports = { append, read, listDays, aggregate, report, dayOf, DIR };
