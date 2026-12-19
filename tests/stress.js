/**
 * 并发压测脚本
 * 用法: node tests/stress.js [并发数]
 * 因为没有真实 LLM Key，/api/chat 会立即返回 401——正好测队列的快速失败路径
 */
'use strict';

const CONCURRENCY = parseInt(process.argv[2] || '20', 10);
const BASE = 'http://127.0.0.1:3000';

async function sendOne(idx) {
  const start = Date.now();
  const events = [];
  let status = 0;
  try {
    const resp = await fetch(BASE + '/api/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ messages: [{ role: 'user', content: '测试#' + idx }] })
    });
    status = resp.status;

    const reader = resp.body.getReader();
    const decoder = new TextDecoder();
    let buf = '';
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true });
      let i;
      while ((i = buf.indexOf('\n\n')) >= 0) {
        const raw = buf.slice(0, i);
        buf = buf.slice(i + 2);
        const lines = raw.split('\n');
        const ev = lines.find(l => l.startsWith('event:'));
        if (ev) events.push(ev.slice(6).trim());
      }
    }
  } catch (e) {
    events.push('fetch_error:' + e.message);
  }
  const ms = Date.now() - start;
  return { idx, status, ms, events };
}

(async () => {
  console.log(`=== 开始压测：${CONCURRENCY} 个并发请求 ===`);
  console.log(`目标: ${BASE}/api/chat`);
  console.log('');

  // 并发发起所有请求
  const t0 = Date.now();
  const results = await Promise.all(
    Array.from({ length: CONCURRENCY }, (_, i) => sendOne(i))
  );
  const totalMs = Date.now() - t0;

  // 统计
  const queuedCount = results.filter(r => r.events.includes('queued')).length;
  const errorCount = results.filter(r => r.events.includes('error')).length;
  const finalCount = results.filter(r => r.events.includes('final')).length;
  const msList = results.map(r => r.ms).sort((a, b) => a - b);

  console.log(`总耗时: ${totalMs}ms`);
  console.log(`请求数: ${results.length}`);
  console.log(`入队(queued): ${queuedCount}`);
  console.log(`最终回答(final): ${finalCount}`);
  console.log(`错误(error): ${errorCount}`);
  console.log(`响应时间: min=${msList[0]}ms, p50=${msList[Math.floor(msList.length/2)]}ms, max=${msList[msList.length-1]}ms`);
  console.log('');

  // 抽查 3 个请求的事件序列
  console.log('=== 抽查 3 个请求的事件序列 ===');
  [0, Math.floor(results.length/2), results.length-1].forEach(i => {
    const r = results[i];
    console.log(`#${r.idx} [${r.ms}ms] ${r.events.join(' → ')}`);
  });

  // 查队列最终状态
  console.log('');
  console.log('=== 队列最终状态 ===');
  try {
    const q = await fetch(BASE + '/api/queue').then(r => r.json());
    console.log(JSON.stringify(q, null, 2));
  } catch (e) {
    console.log('查询失败:', e.message);
  }
})();
