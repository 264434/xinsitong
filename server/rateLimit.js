'use strict';
/**
 * 上游调用节流：并发槽 + 令牌桶 + 429 全局冷却
 *
 * 为什么需要：并发队列只限制「同时在跑的用户请求」，却不管每个请求内部
 * 一轮 Agent 会连发多少次 LLM（降级链 × 重试最坏 3×2=6 次/轮）。
 * 一旦上游 429，所有并发请求仍会继续打，越重试越糟。
 *
 * 实测本账号（glm-4.5-flash）：3 路并发就开始 1302「账户已达到速率限制」，
 * 说明瓶颈是「同时在飞的请求数」而不是单纯的 rps。
 *
 * 这里做三件事：
 *  1) 并发槽：同时在飞的请求数 ≤ maxConcurrency（默认 2）
 *  2) 令牌桶：默认 8 rps / 突发 12，避免瞬时突刺
 *  3) 429 冷却：命中后进程级暂停发请求，排队有上限（超时快速失败，不让用户无限等）
 * 单请求调用预算（maxCalls）由调用方传入，防止一个请求把额度吃光。
 */

const sleep = ms => new Promise(r => setTimeout(r, ms));

const cfg = {
  rps: Number(process.env.LLM_RPS) || 8,
  burst: Number(process.env.LLM_BURST) || 12,
  // 同时在飞的上游请求数上限。实测本账号 3 路并发就开始 1302（账户速率限制），
  // 所以光靠 rps 不够，必须再压一层并发。
  maxConcurrency: Number(process.env.LLM_MAX_CONCURRENCY) || 2,
  // 本地排队（等令牌 / 等并发槽 / 等 429 冷却）的等待上限；
  // 超过才快速失败并提示用户稍后重试，避免用户无限挂住
  queueWaitMs: Number(process.env.LLM_QUEUE_WAIT_MS) || 30000,
  // 首次 429 的冷却基数，连续 429 翻倍，封顶 30s
  cooldownBaseMs: Number(process.env.LLM_COOLDOWN_MS) || 5000,
  cooldownMaxMs: 30000
};

let tokens = cfg.burst;
let lastRefill = Date.now();
let cooldownUntil = 0;
let strike = 0;                 // 连续 429 次数，用于指数冷却
let inFlight = 0;               // 当前在飞的上游请求数
let stat = { calls: 0, waits: 0, rateLimited: 0, last429At: null };

function refill(now) {
  const elapsed = Math.max(0, now - lastRefill);
  tokens = Math.min(cfg.burst, tokens + (elapsed / 1000) * cfg.rps);
  lastRefill = now;
}

function cooldownRemaining(now) {
  return Math.max(0, cooldownUntil - (now || Date.now()));
}

/**
 * 取一个「令牌 + 并发槽」；必要时等待。返回 release()，调用方在请求结束后必须调用。
 * @param {object} o { signal }
 * @returns {Function} release
 * @throws {Error} err.status = 429 表示排队/冷却超时；499 表示已取消
 */
async function acquire(o) {
  const opt = o || {};
  const startedAt = Date.now();
  let coolSince = 0;
  for (;;) {
    if (opt.signal && opt.signal.aborted) {
      const e = new Error('已取消');
      e.status = 499;
      throw e;
    }
    const now = Date.now();
    const cooling = cooldownRemaining(now);
    if (cooling > 0) {
      if (!coolSince) coolSince = now;
      if (now - coolSince + cooling > cfg.queueWaitMs) {
        const e = new Error(`上游限流冷却中（还需 ${Math.ceil(cooling / 1000)} 秒）`);
        e.status = 429;
        e.retryAfterMs = cooling;
        throw e;
      }
      stat.waits++;
      await sleep(Math.min(cooling, 300));
      continue;
    }
    coolSince = 0;
    refill(now);

    if (tokens < 1) {
      stat.waits++;
      const need = (1 - tokens) / cfg.rps * 1000;
      if (now - startedAt + need > cfg.queueWaitMs) {
        const e = new Error('本地限速排队超时，请稍后重试');
        e.status = 429;
        throw e;
      }
      await sleep(Math.max(20, Math.min(need, 200)));
      continue;
    }

    if (inFlight >= cfg.maxConcurrency) {
      stat.waits++;
      if (now - startedAt > cfg.queueWaitMs) {
        const e = new Error('当前咨询较多，排队超时，请稍后重试');
        e.status = 429;
        throw e;
      }
      await sleep(30);
      continue;
    }

    tokens -= 1;
    inFlight += 1;
    stat.calls++;
    let released = false;
    return function release() {
      if (released) return;
      released = true;
      inFlight = Math.max(0, inFlight - 1);
    };
  }
}

/** 记录一次 429：连续命中则指数冷却 */
function report429(o) {
  const opt = o || {};
  strike = Math.min(strike + 1, 6);
  const ms = opt.retryAfterMs
    || Math.min(cfg.cooldownBaseMs * Math.pow(2, strike - 1), cfg.cooldownMaxMs);
  cooldownUntil = Math.max(cooldownUntil, Date.now() + ms);
  stat.rateLimited++;
  stat.last429At = new Date().toISOString();
  return ms;
}

/** 成功一次就复位连续计数 */
function reportOk() {
  strike = 0;
}

function stats() {
  refill(Date.now());
  return {
    rps: cfg.rps,
    burst: cfg.burst,
    maxConcurrency: cfg.maxConcurrency,
    tokens: Math.round(tokens * 10) / 10,
    inFlight,
    cooldownMs: cooldownRemaining(),
    strike,
    ...stat
  };
}

function reset() {
  tokens = cfg.burst;
  lastRefill = Date.now();
  cooldownUntil = 0;
  strike = 0;
  inFlight = 0;
  stat = { calls: 0, waits: 0, rateLimited: 0, last429At: null };
  return stats();
}

module.exports = { cfg, acquire, report429, reportOk, stats, reset, cooldownRemaining };
