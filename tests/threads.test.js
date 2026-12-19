/**
 * 会话 checkpoint 单测：追加 / 重放 / 断点判定 / 容错
 * 用独立临时目录隔离，不碰真实 data/threads
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'threads-'));
process.env.THREAD_DIR = TMP;

const threads = require('../server/threadStore.js');

test.after(() => {
  try { fs.rmSync(TMP, { recursive: true, force: true }); } catch (e) {}
});

test('append + load：追加写、按顺序读回', () => {
  const id = threads.newId();
  assert.ok(/^th_/.test(id));
  assert.strictEqual(threads.append(id, { t: 'user', text: '深圳22K' }), true);
  assert.strictEqual(threads.append(id, { t: 'final', round: 0, content: '好的' }), true);
  const evts = threads.load(id);
  assert.strictEqual(evts.length, 2);
  assert.strictEqual(evts[0].t, 'user');
  assert.strictEqual(evts[0].text, '深圳22K');
  assert.ok(evts[0].ts > 0, '自动补时间戳');
  assert.strictEqual(threads.exists(id), true);
});

test('rebuild：工具调用与结果配对后还原成合法 messages', () => {
  const id = threads.newId();
  threads.append(id, { t: 'user', text: '深圳22K按最低基数' });
  threads.append(id, {
    t: 'assistant_tool_call', round: 0, content: '',
    calls: [{ id: 'call_a', name: 'calcSalary', arguments: { cityKey: 'shenzhen', grossMonthly: 22000 } }]
  });
  threads.append(id, { t: 'tool_result', round: 0, id: 'call_a', result: { summary: { firstMonthNet: 17500.2 } } });
  threads.append(id, { t: 'final', round: 1, content: '到手 17500' });
  threads.append(id, { t: 'done' });

  const st = threads.rebuild(threads.load(id));
  assert.strictEqual(st.status, 'done');
  assert.strictEqual(st.finished, true);
  assert.strictEqual(st.resumable, false, '已完成的会话不允许续跑');
  assert.strictEqual(st.round, 1);
  assert.strictEqual(st.lastFinal, '到手 17500');

  const toolMsg = st.history.find(m => m.role === 'tool');
  assert.strictEqual(toolMsg.tool_call_id, 'call_a');
  assert.deepStrictEqual(JSON.parse(toolMsg.content), { summary: { firstMonthNet: 17500.2 } });

  const asst = st.history.find(m => m.role === 'assistant' && m.tool_calls);
  assert.strictEqual(asst.tool_calls.length, 1);
  assert.strictEqual(asst.tool_calls[0].function.name, 'calcSalary');
  assert.deepStrictEqual(JSON.parse(asst.tool_calls[0].function.arguments), { cityKey: 'shenzhen', grossMonthly: 22000 });
});

test('工具只执行一半：整块丢弃并标记 incomplete，允许续跑', () => {
  const id = threads.newId();
  threads.append(id, { t: 'user', text: '算两个城市' });
  threads.append(id, {
    t: 'assistant_tool_call', round: 0, content: '',
    calls: [
      { id: 'call_a', name: 'calcSalary', arguments: { cityKey: 'shenzhen' } },
      { id: 'call_b', name: 'calcSalary', arguments: { cityKey: 'beijing' } }
    ]
  });
  // 只回了一个结果，第二个还没执行就崩了
  threads.append(id, { t: 'tool_result', round: 0, id: 'call_a', result: { ok: 1 } });

  const st = threads.rebuild(threads.load(id));
  assert.strictEqual(st.status, 'incomplete');
  assert.strictEqual(st.resumable, true);
  assert.strictEqual(st.history.filter(m => m.role === 'assistant').length, 0, '半个工具块不能进历史');
  assert.strictEqual(st.history.filter(m => m.role === 'tool').length, 0);
  assert.strictEqual(st.history.length, 1, '只保留 user');
});

test('error 记录轮次：续跑从出错那一轮开始', () => {
  const id = threads.newId();
  threads.append(id, { t: 'user', text: '深圳22K' });
  threads.append(id, {
    t: 'assistant_tool_call', round: 0, content: '',
    calls: [{ id: 'call_a', name: 'calcSalary', arguments: {} }]
  });
  threads.append(id, { t: 'tool_result', round: 0, id: 'call_a', result: { ok: 1 } });
  threads.append(id, { t: 'error', round: 1, status: 502, message: 'terminated' });

  const st = threads.rebuild(threads.load(id));
  assert.strictEqual(st.status, 'error');
  assert.strictEqual(st.resumable, true);
  assert.strictEqual(st.round, 1, '不是从头再来，而是接着第 1 轮');
  assert.strictEqual(st.history.filter(m => m.role === 'tool').length, 1, '已完成的工具结果要保留，避免重算');
});

test('aborted 与 done 互斥：点停止可续，跑完不可续', () => {
  const a = threads.newId();
  threads.append(a, { t: 'user', text: 'q' });
  threads.append(a, { t: 'aborted', round: 2 });
  assert.strictEqual(threads.rebuild(threads.load(a)).resumable, true);

  const b = threads.newId();
  threads.append(b, { t: 'user', text: 'q' });
  threads.append(b, { t: 'done' });
  assert.strictEqual(threads.rebuild(threads.load(b)).resumable, false);
});

test('容错：损坏行跳过、不存在的会话返回空、非法 id 不写盘', () => {
  const id = threads.newId();
  threads.append(id, { t: 'user', text: 'ok' });
  fs.appendFileSync(path.join(TMP, id + '.jsonl'), '{坏行\n', 'utf8');
  threads.append(id, { t: 'done' });
  const evts = threads.load(id);
  assert.strictEqual(evts.length, 2, '坏行被跳过');
  assert.strictEqual(evts[1].t, 'done');

  assert.deepStrictEqual(threads.load('th_not_exist'), []);
  assert.strictEqual(threads.append('../evil', { t: 'user', text: 'x' }), false, '路径穿越被拒');
  assert.strictEqual(threads.rebuild([]).status, 'empty');
});

test('目录隔离：文件落在 THREAD_DIR 下', () => {
  const id = threads.newId();
  threads.append(id, { t: 'user', text: 'x' });
  assert.ok(fs.existsSync(path.join(TMP, id + '.jsonl')));
});

test('run 索引：runId → threadId 可查，非法 id 不写', () => {
  const tid = threads.newId();
  const rid = 'run_' + Date.now().toString(36);
  assert.strictEqual(threads.indexRun(rid, tid), true);
  assert.strictEqual(threads.findRun(rid), tid);
  assert.strictEqual(threads.findRun('../evil'), null);
  assert.strictEqual(threads.indexRun('../../x', tid), false);
  assert.strictEqual(threads.findRun('run_notexist'), null);
});
