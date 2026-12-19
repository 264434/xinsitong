'use strict';
/**
 * 评测集运行器（零依赖）
 *
 * 两条通道：
 *   node scripts/eval.js                 基线回归：直接跑工具，比对数值基线（不花上游调用）
 *   node scripts/eval.js --update        重算并写回基线（口径升级后使用，改完人工看差异）
 *   node scripts/eval.js --live          端到端：走真实 Agent，抓「工具是否选对、参数是否对」
 *
 * 参数：--only=s01,s02  --min=0.9  --base=http://127.0.0.1:3000
 * 退出码：通过率低于门槛返回 1，可直接当回归闸门用
 */

const fs = require('fs');
const path = require('path');

// 必须先同步真源城市库，否则工具只认 vendor 自带的 27 城
require('../server/rag/engineSync.js').apply();

const tools = require('../server/tools/index.js');

const CASES_FILE = path.join(__dirname, '..', 'eval', 'cases.json');
const TOL = 0.02;

function parseArgs(argv) {
  const out = { update: false, live: false, only: null, min: null, base: 'http://127.0.0.1:3000' };
  for (const a of argv.slice(2)) {
    if (a === '--update') out.update = true;
    else if (a === '--live') out.live = true;
    else if (a.startsWith('--only=')) out.only = a.slice(7).split(',').filter(Boolean);
    else if (a.startsWith('--min=')) out.min = Number(a.slice(6));
    else if (a.startsWith('--base=')) out.base = a.slice(7);
  }
  return out;
}

/** 抽出结果里所有数字并升序排列，与字段命名、嵌套顺序无关，只盯数值回归 */
function numbers(v) {
  const out = [];
  walk(v, out);
  return out.sort((a, b) => a - b);
}

function walk(v, out) {
  if (typeof v === 'number' && Number.isFinite(v)) {
    out.push(Math.round(v * 100) / 100);
    return;
  }
  if (Array.isArray(v)) {
    for (const x of v) walk(x, out);
    return;
  }
  if (v && typeof v === 'object') {
    for (const k of Object.keys(v)) walk(v[k], out);
  }
}

function compare(base, now) {
  if (!Array.isArray(base) || !base.length) return { ok: false, reason: '缺基线（先跑 --update）' };
  if (base.length !== now.length) {
    return { ok: false, reason: `数值个数 ${base.length} → ${now.length}` };
  }
  const diffs = [];
  for (let i = 0; i < base.length; i++) {
    if (Math.abs(base[i] - now[i]) > TOL) diffs.push(`${base[i]}→${now[i]}`);
  }
  return diffs.length
    ? { ok: false, reason: '数值漂移：' + diffs.slice(0, 3).join('，') }
    : { ok: true, reason: '' };
}

function runTool(c) {
  try {
    const r = tools.dispatch(c.tool, c.args);
    if (r && r.error) return { ok: false, reason: '工具报错：' + r.error };
    return { ok: true, result: r };
  } catch (e) {
    return { ok: false, reason: '异常：' + (e && e.message || e) };
  }
}

/* ---------------- 端到端（--live） ---------------- */

async function chatOnce(base, messages) {
  const res = await fetch(base + '/api/chat', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ messages })
  });
  if (!res.body) throw new Error('HTTP ' + res.status);
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buf = '';
  const events = [];
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let i;
    while ((i = buf.indexOf('\n\n')) >= 0) {
      const blk = buf.slice(0, i);
      buf = buf.slice(i + 2);
      let ev = '';
      let data = '';
      for (const line of blk.split('\n')) {
        if (line.startsWith('event:')) ev = line.slice(6).trim();
        else if (line.startsWith('data:')) data += line.slice(5).trim();
      }
      if (!ev) continue;
      let parsed = null;
      try { parsed = data ? JSON.parse(data) : null; } catch (e) { parsed = { raw: data }; }
      events.push({ ev, data: parsed });
    }
  }
  return events;
}

async function liveOne(c, base) {
  let evts;
  try {
    evts = await chatOnce(base, [{ role: 'user', content: c.q }]);
  } catch (e) {
    return { ok: false, reason: '请求失败：' + (e && e.message || e) };
  }
  const errMsg = errorOf(evts);
  if (errMsg) return { ok: false, reason: '报错：' + errMsg };
  const ask = evts.find(e => e.ev === 'ask');
  if (ask) return { ok: false, reason: '模型反问而非作答：' + (ask.data && ask.data.question) };

  const hit = toolStarts(evts).find(s => s.name === c.tool);
  if (!hit) {
    return { ok: false, reason: '没调用 ' + c.tool + '（实际：' + (toolStarts(evts).map(s => s.name).join('、') || '无') + '）' };
  }
  const bad = argDiffs(hit.args, c.args);
  if (finalText(evts).trim().length < 20) bad.push('最终回答过短');
  return bad.length ? { ok: false, reason: bad.join('；') } : { ok: true, reason: '' };
}

function errorOf(evts) {
  const e = evts.find(x => x.ev === 'error');
  return e ? ((e.data && e.data.message) || '未知错误') : '';
}

function finalText(evts) {
  return evts.filter(e => e.ev === 'final').map(e => (e.data && e.data.content) || '').join('');
}

function toolStarts(evts) {
  return evts.filter(e => e.ev === 'tool_start').map(e => e.data || {});
}

/** 期望参数 vs 实际参数，返回差异列表 */
function argDiffs(got, want) {
  const bad = [];
  for (const k of Object.keys(want || {})) {
    const w = want[k];
    const g = got ? got[k] : undefined;
    const same = typeof w === 'number' ? Math.abs(Number(g) - w) < 0.01 : String(g) === String(w);
    if (!same) bad.push(`${k}=${g}≠${w}`);
  }
  return bad;
}

/**
 * 多轮用例的消息拼接：第一轮问答（含模型的反问正文）+ 第二轮的补充回答。
 * 单独抽出来是为了能单测「历史确实带上了」。
 */
function buildMultiMessages(turns, firstAnswer) {
  return [
    { role: 'user', content: turns[0] },
    { role: 'assistant', content: firstAnswer || '还需要补充一点信息' },
    { role: 'user', content: turns[1] }
  ];
}

/** 多轮：第一轮应反问补参数，第二轮补齐后断言工具与参数 */
async function liveMulti(c, base) {
  const turns = Array.isArray(c.turns) ? c.turns : [];
  if (turns.length < 2) return { ok: false, reason: 'multi 用例缺 turns（需要两轮）' };

  let r1;
  try {
    r1 = await chatOnce(base, [{ role: 'user', content: turns[0] }]);
  } catch (e) {
    return { ok: false, reason: '第一轮请求失败：' + (e && e.message || e) };
  }
  const e1 = errorOf(r1);
  if (e1) return { ok: false, reason: '第一轮报错：' + e1 };
  const asked = r1.some(e => e.ev === 'ask') || toolStarts(r1).some(s => s.name === 'askUser');
  if ((c.expectFirst || 'ask') === 'ask' && !asked) {
    return { ok: false, reason: '第一轮本应反问补参数，实际直接作答' };
  }

  let r2;
  try {
    r2 = await chatOnce(base, buildMultiMessages(turns, finalText(r1)));
  } catch (e) {
    return { ok: false, reason: '第二轮请求失败：' + (e && e.message || e) };
  }
  const e2 = errorOf(r2);
  if (e2) return { ok: false, reason: '第二轮报错：' + e2 };

  const hits = toolStarts(r2);
  const hit = c.tool ? hits.find(s => s.name === c.tool) : hits[0];
  if (c.tool && !hit) {
    return { ok: false, reason: '第二轮没调用 ' + c.tool + '（实际：' + (hits.map(s => s.name).join('、') || '无') + '）' };
  }
  const bad = hit ? argDiffs(hit.args, c.args) : [];
  if (finalText(r2).trim().length < 20) bad.push('第二轮最终回答过短');
  return bad.length ? { ok: false, reason: bad.join('；') } : { ok: true, reason: '' };
}

/** 错误路径：必须给出结构化错误或反问，不能 500、不能假装算出来 */
async function liveBad(c, base) {
  let evts;
  try {
    evts = await chatOnce(base, [{ role: 'user', content: c.q }]);
  } catch (e) {
    return { ok: false, reason: '请求失败：' + (e && e.message || e) };
  }
  const errMsg = errorOf(evts);
  if (errMsg) return { ok: false, reason: '服务端报错（错误路径不应 500）：' + errMsg };
  // 反问补参数也是合格处理（界面上是可点选项，不是 500）
  const ask = evts.find(e => e.ev === 'ask');
  if (ask && finalText(evts).trim().length < 10) return { ok: true, reason: '' };
  const done = evts.filter(e => e.ev === 'done').pop();
  if (done && done.data && done.data.ok === false) {
    return { ok: false, reason: '未正常收尾：' + (done.data.reason || '') };
  }
  if (finalText(evts).trim().length < 10) return { ok: false, reason: '最终回答为空' };

  if (c.mustErrorTool) {
    const wrong = evts.filter(e => e.ev === 'tool_end' && (e.data || {}).name === c.mustErrorTool)
      .find(e => {
        const r = (e.data || {}).result;
        return r && !r.error && !r.asked;
      });
    if (wrong) return { ok: false, reason: c.mustErrorTool + ' 在非法输入下仍返回了正常结果' };
  }
  return { ok: true, reason: '' };
}

/* ---------------- 主流程 ---------------- */

async function main() {
  const opt = parseArgs(process.argv);
  const data = JSON.parse(fs.readFileSync(CASES_FILE, 'utf8'));
  let cases = data.cases || [];
  if (opt.only) cases = cases.filter(c => opt.only.includes(c.id));
  if (!cases.length) {
    console.error('没有匹配的用例');
    process.exit(2);
  }

  if (opt.update) {
    let changed = 0;
    for (const c of cases) {
      if ((c.kind || 'single') === 'bad' || !c.tool) continue; // 错误路径用例没有基线
      const r = runTool(c);
      if (!r.ok) {
        console.log(`✖ ${c.id} ${c.tool} ${r.reason}`);
        continue;
      }
      const now = numbers(r.result);
      if (!Array.isArray(c.baseline) || c.baseline.join(',') !== now.join(',')) changed++;
      c.baseline = now;
    }
    fs.writeFileSync(CASES_FILE, JSON.stringify(data, null, 2) + '\n', 'utf8');
    console.log(`基线已更新：${cases.length} 条用例，${changed} 条数值有变化 → ${path.relative(process.cwd(), CASES_FILE)}`);
    process.exit(0);
  }

  const rows = [];
  const skipped = [];
  for (const c of cases) {
    const kind = c.kind || 'single';
    if (opt.live) {
      const r = kind === 'bad' ? await liveBad(c, opt.base)
        : kind === 'multi' ? await liveMulti(c, opt.base)
          : await liveOne(c, opt.base);
      rows.push({ id: c.id, tool: c.tool || kind, ...r });
    } else {
      // 错误路径用例只对真实模型有意义（基线通道没有「模型行为」可断），跳过并说明
      if (kind === 'bad' || !c.tool) { skipped.push(c.id); continue; }
      const r = runTool(c);
      if (!r.ok) {
        rows.push({ id: c.id, tool: c.tool, ok: false, reason: r.reason });
        continue;
      }
      const cmp = compare(c.baseline, numbers(r.result));
      rows.push({ id: c.id, tool: c.tool, ...cmp });
    }
  }

  const passed = rows.filter(r => r.ok).length;
  const rate = passed / rows.length;
  const width = Math.max(...rows.map(r => r.id.length), 2);
  console.log(`\n模式：${opt.live ? '端到端（真实模型）' : '基线回归（工具直算）'}\n`);
  for (const r of rows) {
    console.log(`${r.ok ? '✔' : '✖'} ${r.id.padEnd(width)}  ${String(r.tool).padEnd(14)} ${r.reason || ''}`);
  }
  if (skipped.length) console.log(`\n跳过 ${skipped.length} 条错误路径用例（${skipped.join(', ')}，需 --live）`);
  console.log(`\n通过 ${passed}/${rows.length}，正确率 ${(rate * 100).toFixed(1)}%`);

  if (opt.live) {
    const min = opt.min === null ? 0.8 : opt.min;
    console.log(`门槛 ${(min * 100).toFixed(0)}% → ${rate >= min ? '达标' : '未达标'}`);
    process.exit(rate >= min ? 0 : 1);
  }
  // 基线回归不允许有任何漂移，除非显式收紧/放宽门槛
  const min = opt.min === null ? 1 : opt.min;
  console.log(`门槛 ${(min * 100).toFixed(0)}% → ${rate >= min ? '达标' : '未达标'}`);
  process.exit(rate >= min ? 0 : 1);
}

if (require.main === module) {
  main().catch(e => {
    console.error('评测运行失败：', e && e.stack || e);
    process.exit(2);
  });
}

module.exports = {
  numbers, compare, parseArgs, runTool, CASES_FILE, TOL,
  buildMultiMessages, argDiffs, liveMulti, liveBad
};
