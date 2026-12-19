'use strict';
/**
 * 异步长任务：导出飞书、批量测算这类「上游一慢就吃满 150s 预算」的动作改成入队执行。
 *
 * 设计：
 * - 状态机 queued → running → done / failed，进程重启后未完成的任务标记 interrupted（不自动重跑，避免重复导出）
 * - 内存 Map 为准，data/tasks/<id>.json 双写；落盘用「写临时文件 → rename」保证原子
 * - 类型→执行函数由任务模块自己注册（register），本模块不认识任何业务
 *
 *   const { taskId } = tasks.submit({ type:'export:feishu', payload:{...} })
 *   const t = await tasks.waitFor(taskId, 15000)   // 等到 done/failed 或超时
 */

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const DIR = process.env.TASKS_DIR || path.join(__dirname, '..', 'data', 'tasks');
const MAX_KEEP = Number(process.env.TASKS_MAX_KEEP) || 200;

const STATES = { QUEUED: 'queued', RUNNING: 'running', DONE: 'done', FAILED: 'failed', INTERRUPTED: 'interrupted' };

const mem = new Map();
const handlers = new Map();
const queue = [];
let pumping = false;

function newId() {
  return 't' + Date.now().toString(36) + crypto.randomBytes(3).toString('hex');
}

function fileOf(taskId) {
  return path.join(DIR, taskId + '.json');
}

function save(t) {
  try {
    fs.mkdirSync(DIR, { recursive: true });
    const tmp = fileOf(t.id) + '.' + process.pid + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(t, null, 2));
    fs.renameSync(tmp, fileOf(t.id));
  } catch (e) {
    // 落盘失败不影响内存中的任务执行，但要在日志里留痕
    console.error('[tasks] 任务落盘失败：' + (e && e.message || e));
  }
}

/** 注册任务类型；同名覆盖（测试与热替换用） */
function register(type, handler) {
  handlers.set(type, handler);
}

/** 提交任务：立即返回 taskId，执行在下一个事件循环开始 */
function submit(opts) {
  const o = opts || {};
  const type = o.type;
  if (!type) return { error: '缺少任务类型 type', code: 'BAD_TASK' };
  if (!handlers.has(type)) {
    return { error: '未知任务类型：' + type, code: 'BAD_TASK_TYPE', expected: Array.from(handlers.keys()).join(' / ') };
  }
  const t = {
    id: newId(),
    type,
    label: String(o.label || type).slice(0, 120),
    payload: o.payload || {},
    status: STATES.QUEUED,
    createdAt: new Date().toISOString(),
    startedAt: null,
    finishedAt: null,
    result: null,
    error: null,
    attempts: 0
  };
  mem.set(t.id, t);
  save(t);
  queue.push(t.id);
  setImmediate(pump);
  return { ok: true, taskId: t.id, status: t.status };
}

async function pump() {
  if (pumping) return;
  pumping = true;
  try {
    while (queue.length) {
      const id = queue.shift();
      const t = mem.get(id);
      if (!t || t.status !== STATES.QUEUED) continue;
      await exec(t);
    }
  } finally {
    pumping = false;
  }
}

async function exec(t) {
  t.status = STATES.RUNNING;
  t.startedAt = new Date().toISOString();
  t.attempts += 1;
  save(t);
  try {
    const fn = handlers.get(t.type);
    t.result = (await fn(t.payload, t)) || null;
    t.status = STATES.DONE;
  } catch (e) {
    t.status = STATES.FAILED;
    t.error = {
      message: (e && e.message) || String(e),
      code: (e && e.code) || 'TASK_FAILED'
    };
  }
  t.finishedAt = new Date().toISOString();
  save(t);
  prune();
}

function prune() {
  try {
    const files = fs.readdirSync(DIR).filter(f => f.endsWith('.json'));
    if (files.length <= MAX_KEEP) return [];
    const items = files.map(f => {
      const p = path.join(DIR, f);
      return { p, at: fs.statSync(p).mtimeMs };
    }).sort((a, b) => a.at - b.at);
    const extra = items.slice(0, items.length - MAX_KEEP);
    for (const x of extra) fs.rmSync(x.p, { force: true });
    return extra.map(x => path.basename(x.p, '.json'));
  } catch (e) {
    return [];
  }
}

/** 取任务：先内存，再落盘（进程重启后也能查历史） */
function get(taskId) {
  if (!taskId) return null;
  const hit = mem.get(taskId);
  if (hit) return hit;
  try {
    const t = JSON.parse(fs.readFileSync(fileOf(taskId), 'utf8'));
    mem.set(t.id, t);
    return t;
  } catch (e) {
    return null;
  }
}

/** 等待任务到达终态：返回终态任务；超时返回当时状态（不是错误） */
async function waitFor(taskId, timeoutMs, stepMs) {
  const deadline = Date.now() + (Number(timeoutMs) || 0);
  const step = Number(stepMs) || 50;
  for (;;) {
    const t = get(taskId);
    if (!t) return null;
    if (t.status === STATES.DONE || t.status === STATES.FAILED || t.status === STATES.INTERRUPTED) return t;
    if (Date.now() >= deadline) return t;
    await new Promise(r => setTimeout(r, step));
  }
}

/** 启动时调用：从磁盘恢复历史任务，把没跑完的标记为 interrupted */
function load() {
  let files = [];
  try {
    files = fs.readdirSync(DIR).filter(f => f.endsWith('.json'));
  } catch (e) {
    return { loaded: 0, interrupted: 0 };
  }
  let loaded = 0;
  let interrupted = 0;
  for (const f of files) {
    let t;
    try {
      t = JSON.parse(fs.readFileSync(path.join(DIR, f), 'utf8'));
    } catch (e) {
      continue;
    }
    if (!t || !t.id) continue;
    loaded++;
    if (t.status === STATES.QUEUED || t.status === STATES.RUNNING) {
      t.status = STATES.INTERRUPTED;
      t.finishedAt = new Date().toISOString();
      t.error = { message: '进程重启，任务被中断，请重新提交', code: 'INTERRUPTED' };
      interrupted++;
      save(t);
    }
    mem.set(t.id, t);
  }
  return { loaded, interrupted };
}

function stats() {
  const by = {};
  for (const t of mem.values()) by[t.status] = (by[t.status] || 0) + 1;
  return { total: mem.size, queued: queue.length, byStatus: by, dir: DIR };
}

/** 测试专用：清空内存与队列（不动磁盘） */
function reset() {
  mem.clear();
  queue.length = 0;
}

load();

module.exports = { submit, get, waitFor, register, load, stats, reset, prune, STATES, DIR, MAX_KEEP };
