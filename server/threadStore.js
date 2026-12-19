'use strict';
/**
 * 会话 checkpoint：一次对话一个 JSONL，追加写、不重写历史。
 * 目的：断流 / 进程重启后能接着跑，已算出的工具结果不重算。
 * 纪律：磁盘异常一律静默降级（返回 false），绝不阻断主流程。
 */

const fs = require('fs');
const path = require('path');

const DIR = process.env.THREAD_DIR || path.join(__dirname, '..', 'data', 'threads');
const MAX_EVENTS = Number(process.env.THREAD_MAX_EVENTS) || 2000;

function ensureDir() {
  fs.mkdirSync(DIR, { recursive: true });
}

function safeId(threadId) {
  return String(threadId || '').replace(/[^A-Za-z0-9_-]/g, '');
}

/** 只接受本模块生成的 id 形态；带路径分隔符/点的直接拒绝，杜绝穿越 */
function validId(threadId) {
  return /^[A-Za-z0-9_-]{4,64}$/.test(String(threadId || ''));
}

function fileOf(threadId) {
  return path.join(DIR, safeId(threadId) + '.jsonl');
}

function newId() {
  return 'th_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
}

/** 追加一条事件；返回是否写成功 */
function append(threadId, evt) {
  if (!validId(threadId) || !evt || !evt.t) return false;
  try {
    ensureDir();
    const line = JSON.stringify(Object.assign({ ts: Date.now() }, evt)) + '\n';
    fs.appendFileSync(fileOf(threadId), line, 'utf8');
    return true;
  } catch (e) {
    return false;
  }
}

/** 读全部事件；损坏行跳过，文件不存在返回 [] */
function load(threadId) {
  if (!validId(threadId)) return [];
  try {
    const txt = fs.readFileSync(fileOf(threadId), 'utf8');
    const out = [];
    for (const line of txt.split('\n')) {
      const s = line.trim();
      if (!s) continue;
      try { out.push(JSON.parse(s)); } catch (e) { /* 跳过损坏行 */ }
    }
    return out.length > MAX_EVENTS ? out.slice(-MAX_EVENTS) : out;
  } catch (e) {
    return [];
  }
}

function exists(threadId) {
  if (!validId(threadId)) return false;
  try { return fs.existsSync(fileOf(threadId)); } catch (e) { return false; }
}

/**
 * 重放事件 → 可续跑的 messages
 * 规则：一个 assistant_tool_call 必须等全部 tool_result 到齐才入历史，
 *       否则整块丢弃（工具可能执行到一半崩了，宁可重调；工具缓存让重调≈免费）。
 * @returns {{history:Array, round:number, status:string, lastFinal:string, finished:boolean}}
 */
function rebuild(events) {
  const history = [];
  let round = 0;
  let status = 'empty';
  let lastFinal = '';
  let open = null;   // 等待配对的 assistant_tool_call
  let results = [];

  const dropBlock = () => {
    if (open) status = 'incomplete';
    open = null;
    results = [];
  };

  for (const e of events || []) {
    if (!e || !e.t) continue;
    if (e.t === 'user') {
      dropBlock();
      history.push({ role: 'user', content: String(e.text || '') });
      status = 'open';
      continue;
    }
    if (e.t === 'assistant_tool_call') {
      dropBlock();
      open = {
        round: Number(e.round) || 0,
        content: String(e.content || ''),
        calls: Array.isArray(e.calls) ? e.calls.filter(c => c && c.id && c.name) : []
      };
      results = [];
      continue;
    }
    if (e.t === 'tool_result') {
      if (!open) continue;
      if (!open.calls.some(c => c.id === e.id)) continue;
      results.push({ id: e.id, result: e.result });
      if (open.calls.length && results.length >= open.calls.length) {
        history.push({
          role: 'assistant',
          content: open.content,
          tool_calls: open.calls.map(c => ({
            id: c.id,
            type: 'function',
            function: { name: c.name, arguments: JSON.stringify(c.arguments || {}) }
          }))
        });
        for (const r of results) {
          history.push({ role: 'tool', tool_call_id: r.id, content: JSON.stringify(r.result) });
        }
        round = open.round + 1;
        open = null;
        results = [];
        status = 'open';
      }
      continue;
    }
    if (e.t === 'final') {
      lastFinal = String(e.content || '');
      if (lastFinal) history.push({ role: 'assistant', content: lastFinal });
      continue;
    }
    if (e.t === 'done') {
      dropBlock();
      status = 'done';
      continue;
    }
    if (e.t === 'error') {
      dropBlock();
      status = 'error';
      if (e.round) round = Number(e.round);
      continue;
    }
    if (e.t === 'aborted') {
      dropBlock();
      status = 'aborted';
      if (e.round) round = Number(e.round);
    }
  }

  // 收尾仍在等结果的工具块 = 执行到一半中断
  if (open) status = 'incomplete';

  return {
    history,
    round,
    status,
    lastFinal,
    finished: status === 'done',
    // 只有「没跑完」才允许续跑
    resumable: status === 'error' || status === 'aborted' || status === 'incomplete'
  };
}

/* ---------------- run 索引：runId → threadId ---------------- */

const RUN_MAX = 500;

function runsFile() {
  return path.join(DIR, 'runs.json');
}

function readRuns() {
  try { return JSON.parse(fs.readFileSync(runsFile(), 'utf8')) || {}; } catch (e) { return {}; }
}

/** 记一次运行归属，供「凭 runId 回放」用；失败静默 */
function indexRun(runId, threadId) {
  if (!validId(runId) || !validId(threadId)) return false;
  try {
    ensureDir();
    const map = readRuns();
    map[runId] = { threadId, at: Date.now() };
    const keys = Object.keys(map);
    if (keys.length > RUN_MAX) {
      keys.sort((a, b) => (map[a].at || 0) - (map[b].at || 0));
      for (const k of keys.slice(0, keys.length - RUN_MAX)) delete map[k];
    }
    fs.writeFileSync(runsFile(), JSON.stringify(map), 'utf8');
    return true;
  } catch (e) {
    return false;
  }
}

/** runId → threadId */
function findRun(runId) {
  if (!validId(runId)) return null;
  const hit = readRuns()[String(runId)];
  return hit && hit.threadId ? hit.threadId : null;
}

/** 清理超过 N 天的会话文件（默认 7 天） */function prune(days) {
  const maxAge = (Number(days) || 7) * 24 * 3600 * 1000;
  const now = Date.now();
  let removed = 0;
  try {
    for (const f of fs.readdirSync(DIR)) {
      if (!f.endsWith('.jsonl')) continue;
      const p = path.join(DIR, f);
      try {
        if (now - fs.statSync(p).mtimeMs > maxAge) { fs.unlinkSync(p); removed++; }
      } catch (e) {}
    }
  } catch (e) {}
  return removed;
}

module.exports = { DIR, newId, append, load, exists, rebuild, prune, indexRun, findRun };
