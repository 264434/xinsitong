/**
 * 流式解析单测（mock 全局 fetch + SSE 流，不联网）
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert');

// 关掉节流干扰（大额度 + 极短冷却），保留「429 不原地重试」的真实语义
process.env.LLM_BURST = '10000';
process.env.LLM_RPS = '10000';
process.env.LLM_QUEUE_WAIT_MS = '3000';
process.env.LLM_COOLDOWN_MS = '5';

const { chatStreamOnce, chatWithFailover, LlmError } = require('../server/llm.js');
const limiter = require('../server/rateLimit.js');

test.beforeEach(() => limiter.reset());

const T1 = { provider: 'zhipu', baseURL: 'https://a.example/v4', apiKey: 'k1', model: 'glm-main' };

function sse(chunks, opts = {}) {
  const encoder = new TextEncoder();
  let i = 0;
  const body = new ReadableStream({
    pull(ctrl) {
      if (i >= chunks.length) {
        if (opts.failAtEnd) ctrl.error(new Error('socket hang up'));
        else ctrl.close();
        return;
      }
      ctrl.enqueue(encoder.encode(chunks[i++]));
    }
  });
  return {
    ok: true,
    status: 200,
    headers: { get: () => 'text/event-stream; charset=utf-8' },
    body
  };
}

const d = (obj) => 'data: ' + JSON.stringify(obj) + '\n\n';

function withFetch(fake, fn) {
  const original = global.fetch;
  global.fetch = fake;
  return Promise.resolve().then(fn).finally(() => { global.fetch = original; });
}

test('纯内容流：逐字回调 + 汇总 content', async () => {
  const deltas = [];
  const chunks = [
    d({ choices: [{ delta: { content: '你' } }] }),
    d({ choices: [{ delta: { content: '好' } }] }),
    d({ choices: [{ delta: { content: '呀' }, finish_reason: 'stop' }] }),
    'data: [DONE]\n\n'
  ];
  await withFetch(async () => sse(chunks), async () => {
    const msg = await chatStreamOnce(T1, [], [], { onDelta: t => deltas.push(t) });
    assert.deepStrictEqual(deltas, ['你', '好', '呀']);
    assert.strictEqual(msg.content, '你好呀');
    assert.strictEqual(msg.tool_calls, undefined);
  });
});

test('推理内容走 onThinking，正文走 onDelta', async () => {
  const think = [];
  const deltas = [];
  const chunks = [
    d({ choices: [{ delta: { reasoning_content: '先查深圳基数…' } }] }),
    d({ choices: [{ delta: { reasoning_content: '再算个税。' } }] }),
    d({ choices: [{ delta: { content: '到手 1.6 万' } }] })
  ];
  await withFetch(async () => sse(chunks), async () => {
    const msg = await chatStreamOnce(T1, [], [], {
      onThinking: t => think.push(t),
      onDelta: t => deltas.push(t)
    });
    assert.deepStrictEqual(think, ['先查深圳基数…', '再算个税。']);
    assert.deepStrictEqual(deltas, ['到手 1.6 万']);
    assert.strictEqual(msg.content, '到手 1.6 万');
  });
});

test('tool_calls 分片按 index 合并成完整调用', async () => {
  const chunks = [
    d({ choices: [{ delta: { tool_calls: [{ index: 0, id: 'call_a', function: { name: 'calcSal', arguments: '{"cityKey":"shen' } }] } }] }),
    d({ choices: [{ delta: { tool_calls: [{ index: 0, function: { name: 'ary', arguments: 'zhen","grossMonthly":22000' } }] } }] }),
    d({ choices: [{ delta: { tool_calls: [{ index: 1, id: 'call_b', function: { name: 'lookupRule', arguments: '{"keyword":"试用期"}' } }] } }] }),
    d({ choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: '}' } }] } }] }),
    d({ choices: [{ delta: {}, finish_reason: 'tool_calls' }] })
  ];
  await withFetch(async () => sse(chunks), async () => {
    const msg = await chatStreamOnce(T1, [], []);
    assert.strictEqual(msg.tool_calls.length, 2);
    assert.strictEqual(msg.tool_calls[0].function.name, 'calcSalary');
    assert.deepStrictEqual(JSON.parse(msg.tool_calls[0].function.arguments), { cityKey: 'shenzhen', grossMonthly: 22000 });
    assert.strictEqual(msg.tool_calls[1].function.name, 'lookupRule');
    assert.deepStrictEqual(JSON.parse(msg.tool_calls[1].function.arguments), { keyword: '试用期' });
  });
});

test('已输出内容后流中断：不重试、不换目标（避免重复半截回答）', async () => {
  let calls = 0;
  const deltas = [];
  const retries = [];
  await withFetch(async () => {
    calls++;
    return sse([d({ choices: [{ delta: { content: '开头' } }] })], { failAtEnd: true });
  }, async () => {
    await assert.rejects(
      () => chatWithFailover([T1], [], [], {
        stream: true,
        baseDelayMs: 5,
        totalBudgetMs: 5000,
        onDelta: t => deltas.push(t),
        onRetry: r => retries.push(r)
      }),
      (e) => e instanceof LlmError
    );
    assert.deepStrictEqual(deltas, ['开头']);
    assert.strictEqual(calls, 1, '不应该重试');
    assert.strictEqual(retries.length, 0);
  });
});

test('流式未输出即失败：429 不原地重试，交给全局冷却', async () => {
  let calls = 0;
  const retries = [];
  await withFetch(async () => {
    calls++;
    return {
      ok: false, status: 429,
      headers: { get: () => 'application/json' },
      text: async () => JSON.stringify({ error: { message: '访问量过大' } })
    };
  }, async () => {
    await assert.rejects(
      () => chatWithFailover([T1], [], [], {
        stream: true,
        maxAttemptsPerTarget: 2,
        baseDelayMs: 5,
        totalBudgetMs: 5000,
        onRetry: r => retries.push(r)
      }),
      /所有模型当前都不可用/
    );
    assert.strictEqual(calls, 1, '429 后不再重试同一目标');
    assert.strictEqual(retries.length, 1);
    assert.strictEqual(retries[0].throttled, true);
  });
});

test('网关忽略 stream 回整包 JSON 时自动兼容', async () => {
  const deltas = [];
  await withFetch(async () => ({
    ok: true, status: 200,
    headers: { get: () => 'application/json' },
    text: async () => JSON.stringify({ choices: [{ message: { content: '整包答案' } }] })
  }), async () => {
    const msg = await chatStreamOnce(T1, [], [], { onDelta: t => deltas.push(t) });
    assert.strictEqual(msg.content, '整包答案');
    assert.deepStrictEqual(deltas, ['整包答案']);
  });
});

test('外部 signal 中止：抛 499 且不重试', async () => {
  const ctrl = new AbortController();
  let calls = 0;
  await withFetch(async (url, init) => {
    calls++;
    // 模拟长时间无响应，监听 signal
    return new Promise((resolve, reject) => {
      if (init && init.signal) {
        init.signal.addEventListener('abort', () => {
          const e = new Error('aborted');
          e.name = 'AbortError';
          reject(e);
        });
      }
      setTimeout(() => ctrl.abort(), 10);
    });
  }, async () => {
    await assert.rejects(
      () => chatWithFailover([T1], [], [], {
        stream: true,
        signal: ctrl.signal,
        baseDelayMs: 5,
        totalBudgetMs: 5000
      }),
      (e) => e instanceof LlmError && e.status === 499
    );
    assert.strictEqual(calls, 1);
  });
});
