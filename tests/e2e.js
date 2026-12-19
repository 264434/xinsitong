/**
 * 端到端自检：真实调用 /api/chat，断言 SSE 正常、tool 被调用、返回 final
 * 用法：node tests/e2e.js ["你的问题"]
 */
'use strict';

const BASE = process.env.E2E_BASE || 'http://127.0.0.1:3000';
const question = process.argv[2] || '深圳 22K 按最低基数缴社保，帮我算到手多少';

(async () => {
  const cfg = await fetch(BASE + '/api/config').then(r => r.json());
  console.log('[e2e] config:', JSON.stringify(cfg));
  if (!cfg.hasKey) {
    console.error('[e2e] FAIL: 服务端没有 Key，请检查 .env 并重启');
    process.exit(1);
  }

  const resp = await fetch(BASE + '/api/chat', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ messages: [{ role: 'user', content: question }] })
  });
  if (!resp.ok || !resp.body) {
    console.error('[e2e] FAIL: HTTP ' + resp.status);
    process.exit(1);
  }

  const reader = resp.body.getReader();
  const decoder = new TextDecoder('utf-8');
  let buffer = '';
  const seen = { tool_start: 0, tool_end: 0, final: 0, error: 0, retry: 0 };
  let errorMsg = '';

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });

    let idx;
    while ((idx = buffer.indexOf('\n\n')) >= 0) {
      const raw = buffer.slice(0, idx);
      buffer = buffer.slice(idx + 2);

      let event = 'message';
      const dataLines = [];
      raw.split('\n').forEach(line => {
        if (line.startsWith('event:')) event = line.slice(6).trim();
        else if (line.startsWith('data:')) dataLines.push(line.slice(5).trim());
      });
      if (!dataLines.length) continue;

      let data;
      try { data = JSON.parse(dataLines.join('\n')); } catch (_) { continue; }
      if (seen[event] !== undefined) seen[event]++;

      if (event === 'retry') console.log('[retry]', data.model, data.reason, data.delayMs + 'ms', 'attempt', data.attempt);
      if (event === 'tool_start') console.log('[tool→]', data.name, JSON.stringify(data.args));
      if (event === 'tool_end') console.log('[tool←]', data.name, JSON.stringify(data.result).slice(0, 200));
      if (event === 'final') console.log('[final]', (data.content || '').slice(0, 400));
      if (event === 'error') { errorMsg = data.message; console.error('[error]', data.message); }
    }
  }

  console.log('[e2e] events:', JSON.stringify(seen));

  if (seen.error) { console.error('[e2e] FAIL: 服务端返回错误'); process.exit(1); }
  if (!seen.tool_start || !seen.tool_end) { console.error('[e2e] FAIL: 模型没有调用任何 tool'); process.exit(1); }
  if (!seen.final) { console.error('[e2e] FAIL: 没有收到 final 回答'); process.exit(1); }
  console.log('[e2e] PASS');
})().catch(e => {
  console.error('[e2e] FAIL:', e.message);
  process.exit(1);
});
