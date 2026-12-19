'use strict';

/**
 * 前端测试用的 /api/chat mock：按 SSE 协议回放脚本化事件，完全不请求真实模型。
 * scripts 为「每次请求一组事件」的数组，请求次数超出时复用最后一组。
 */

const toSse = (events) =>
  events.map(([ev, data]) => `event: ${ev}\ndata: ${JSON.stringify(data)}\n\n`).join('');

async function mockChat(page, scripts) {
  const calls = [];

  await page.route('**/api/chat', async (route) => {
    let payload = {};
    try {
      payload = route.request().postDataJSON() || {};
    } catch (e) {
      payload = {};
    }
    calls.push(payload);

    const events = scripts[Math.min(calls.length - 1, scripts.length - 1)];
    await route.fulfill({
      status: 200,
      headers: {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache'
      },
      body: toSse(events)
    });
  });

  return { calls };
}

module.exports = { mockChat, toSse };
