'use strict';
const test = require('node:test');
const assert = require('node:assert');

// 小窗口便于确定性验证：突发 2 个令牌、每秒补 1 个、最多等 100ms
process.env.LLM_BURST = '2';
process.env.LLM_RPS = '1';
process.env.LLM_QUEUE_WAIT_MS = '100';

const limiter = require('../server/rateLimit.js');
const tools = require('../server/tools/index.js');

test.beforeEach(() => limiter.reset());

test('令牌桶：突发额度内放行，额度耗尽后超时快速失败', async () => {
  await limiter.acquire();
  await limiter.acquire();
  const t0 = Date.now();
  await assert.rejects(() => limiter.acquire(), e => e.status === 429);
  assert.ok(Date.now() - t0 < 800, '应在 maxWait 附近快速失败，而不是长时间挂住');
});

test('并发槽：在飞请求达到上限后排队，释放后立刻放行', async () => {
  // 令牌给足，专门验证并发上限（实测 12 并发就能把上游打出 429）
  limiter.cfg.burst = 10;
  limiter.cfg.maxConcurrency = 2;
  limiter.reset();

  const r1 = await limiter.acquire();
  await limiter.acquire();
  assert.strictEqual(limiter.stats().inFlight, 2);

  await assert.rejects(() => limiter.acquire(), e => e.status === 429 && /咨询较多/.test(e.message));
  assert.strictEqual(limiter.stats().inFlight, 2, '排队超时不应占用并发槽');

  r1();
  r1(); // 重复 release 不应把计数弄成负数
  assert.strictEqual(limiter.stats().inFlight, 1);
  const r3 = await limiter.acquire();
  assert.strictEqual(limiter.stats().inFlight, 2);
  r3();
  limiter.cfg.burst = 2;
  limiter.cfg.maxConcurrency = 4;
  limiter.reset();
});

test('429 冷却：冷却期内不再发请求，等待超上限直接 429', async () => {
  const ms = limiter.report429({ retryAfterMs: 30000 });
  assert.ok(ms >= 30000);
  assert.ok(limiter.cooldownRemaining() > 20000);
  await assert.rejects(() => limiter.acquire(), e => e.status === 429 && /冷却/.test(e.message));
  assert.strictEqual(limiter.stats().rateLimited, 1);
});

test('连续 429 指数冷却，成功后复位', () => {
  limiter.reset();
  const a = limiter.report429();
  assert.strictEqual(a, limiter.cfg.cooldownBaseMs);
  const b = limiter.report429();
  assert.strictEqual(b, limiter.cfg.cooldownBaseMs * 2);
  assert.strictEqual(limiter.stats().strike, 2);
  limiter.reportOk();
  assert.strictEqual(limiter.stats().strike, 0);
});

test('工具层：同参数第二次调用命中缓存，不再重复计算', () => {
  tools.clearCache();
  const args = { cityKey: 'cn530100', grossMonthly: 12000, socialBaseMode: 'min', hfRate: 0.05 };
  const first = tools.dispatch('calcSalary', args);
  const second = tools.dispatch('calcSalary', args);
  assert.strictEqual(first.error, undefined);
  assert.strictEqual(first.summary.firstMonthNet, second.summary.firstMonthNet);
  assert.strictEqual(second.cached, true);
  assert.strictEqual(first.cached, undefined);
});

test('cityKey 自愈：中文名/别名直接纠正为真源 key，省掉一轮往返', () => {
  assert.strictEqual(tools.fixCityKey({ cityKey: '昆明' }).cityKey, 'cn530100');
  assert.strictEqual(tools.fixCityKey({ cityKey: '洛阳市' }).cityKey, 'cn410300');
  assert.strictEqual(tools.fixCityKey({ cityKey: '阿坝藏族羌族自治州' }).cityKey, 'cn513200');
  // 已是真源 key 时原样返回
  assert.strictEqual(tools.fixCityKey({ cityKey: 'shenzhen' }).cityKey, 'shenzhen');
  // 修不了的保持原样，交给工具报错
  assert.strictEqual(tools.fixCityKey({ cityKey: 'kunming' }).cityKey, 'kunming');
});
