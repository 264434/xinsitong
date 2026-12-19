/**
 * 重试 / 降级链单测（mock 全局 fetch，不联网）
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert');

// 关掉节流对单测的干扰：大额度 + 极短冷却，保留「429 不重试同目标」的真实语义
process.env.LLM_BURST = '10000';
process.env.LLM_RPS = '10000';
process.env.LLM_QUEUE_WAIT_MS = '3000';
process.env.LLM_COOLDOWN_MS = '5';

const { chatWithFailover, chatOnce, LlmError } = require('../server/llm.js');
const limiter = require('../server/rateLimit.js');

test.beforeEach(() => limiter.reset());

const T1 = { provider: 'zhipu', baseURL: 'https://a.example/v4', apiKey: 'k1', model: 'glm-main' };
const T2 = { provider: 'siliconflow', baseURL: 'https://b.example/v1', apiKey: 'k2', model: 'qwen' };

function res(status, body) {
  return {
    ok: status >= 200 && status < 300,
    status,
    text: async () => JSON.stringify(body)
  };
}

const okMsg = { content: 'ok', tool_calls: [] };
const okBody = { choices: [{ message: okMsg }] };
const rateLimit = { error: { code: '1305', message: '该模型当前访问量过大' } };

// 记录 fetch 被调用的顺序，并恢复原值
function withFetch(fake, fn) {
  const original = global.fetch;
  global.fetch = fake;
  return Promise.resolve().then(fn).finally(() => { global.fetch = original; });
}

const fastOpts = { baseDelayMs: 5, totalBudgetMs: 5000 };

test('429 不再原地重试：冷却后换下一个目标成功', async () => {
  let calls = 0;
  const retries = [];
  await withFetch(async () => {
    calls++;
    return calls === 1 ? res(429, rateLimit) : res(200, okBody);
  }, async () => {
    const msg = await chatWithFailover([T1, T2], [], [], {
      ...fastOpts,
      onRetry: r => retries.push(r)
    });
    assert.strictEqual(msg.content, 'ok');
    assert.strictEqual(calls, 2);
    assert.strictEqual(retries.length, 1);
    assert.strictEqual(retries[0].model, 'glm-main');
    assert.strictEqual(retries[0].throttled, true);
    assert.ok(/限流/.test(retries[0].reason));
    assert.strictEqual(limiter.stats().rateLimited, 1);
  });
});

test('账户级 429（1302）：冷却后重试同一目标，不浪费降级目标', async () => {
  let calls = 0;
  const models = [];
  const retries = [];
  await withFetch(async (url) => {
    calls++;
    models.push(url);
    return calls === 1
      ? res(429, { error: { code: '1302', message: '您的账户已达到速率限制，请您控制请求频率' } })
      : res(200, okBody);
  }, async () => {
    const msg = await chatWithFailover([T1, T2], [], [], {
      ...fastOpts,
      onRetry: r => retries.push(r)
    });
    assert.strictEqual(msg.content, 'ok');
    assert.strictEqual(calls, 2);
    assert.ok(models.every(u => u.includes('a.example')), '账户级限流换模型没用，应重试同一目标');
    assert.strictEqual(retries[0].throttled, true);
    assert.ok(/账户级限流/.test(retries[0].reason));
  });
});

test('401 鉴权失败：不重试，直接换下一个目标', async () => {
  const urls = [];
  await withFetch(async (url) => {
    urls.push(url);
    return url.includes('a.example') ? res(401, { error: { message: 'bad key' } }) : res(200, okBody);
  }, async () => {
    const msg = await chatWithFailover([T1, T2], [], [], { ...fastOpts, onRetry: () => assert.fail('不应重试') });
    assert.strictEqual(msg.content, 'ok');
    assert.strictEqual(urls.length, 2);
    assert.ok(urls[1].includes('b.example'));
  });
});

test('全部 429：每个目标只打一次（不原地重试），错误信息含所有模型', async () => {
  let calls = 0;
  await withFetch(async () => { calls++; return res(429, rateLimit); }, async () => {
    await assert.rejects(
      () => chatWithFailover([T1, T2], [], [], { ...fastOpts, maxAttemptsPerTarget: 2, onRetry: () => {} }),
      (err) => {
        assert.ok(err instanceof LlmError);
        assert.strictEqual(err.status, 503);
        assert.ok(err.message.includes('glm-main'), '应包含第一个模型');
        assert.ok(err.message.includes('qwen'), '应包含第二个模型');
        return true;
      }
    );
    assert.strictEqual(calls, 2, '429 后不再重试同一目标，请求数应等于目标数');
  });
});

test('超时（AbortError）视为可重试', async () => {
  let calls = 0;
  await withFetch(async () => {
    calls++;
    if (calls === 1) {
      const e = new Error('aborted');
      e.name = 'AbortError';
      throw e;
    }
    return res(200, okBody);
  }, async () => {
    const msg = await chatWithFailover([T1], [], [], { ...fastOpts, onRetry: () => {} });
    assert.strictEqual(msg.content, 'ok');
    assert.strictEqual(calls, 2);
  });
});

test('400 参数错误：直接失败，不降级', async () => {
  let calls = 0;
  await withFetch(async () => { calls++; return res(400, { error: { message: 'invalid parameter' } }); }, async () => {
    await assert.rejects(
      () => chatWithFailover([T1, T2], [], [], { ...fastOpts }),
      /invalid parameter/
    );
    assert.strictEqual(calls, 1);
  });
});

test('无目标时抛出明确错误', async () => {
  await assert.rejects(() => chatWithFailover([], [], [], fastOpts), /尚未配置任何模型/);
});

test('单请求调用预算：达到 LLM_MAX_CALLS 就停，不会把降级链×重试打满', async () => {
  const old = process.env.LLM_MAX_CALLS;
  process.env.LLM_MAX_CALLS = '3';
  let calls = 0;
  await withFetch(async () => { calls++; return res(500, { error: { message: 'busy' } }); }, async () => {
    await assert.rejects(
      () => chatWithFailover([T1, T2, T2], [], [], { ...fastOpts, maxAttemptsPerTarget: 2, onRetry: () => {} }),
      (err) => {
        assert.strictEqual(err.status, 503);
        assert.ok(/上限/.test(err.message), err.message);
        return true;
      }
    );
    assert.strictEqual(calls, 3, '最多只打 3 次上游');
  });
  if (old === undefined) delete process.env.LLM_MAX_CALLS; else process.env.LLM_MAX_CALLS = old;
});

test('chatOnce 保留单次调用语义（旧接口兼容）', async () => {
  await withFetch(async () => res(200, okBody), async () => {
    const msg = await chatOnce(T1, [], []);
    assert.strictEqual(msg.content, 'ok');
  });
});
