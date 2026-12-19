/**
 * LLM 适配层：OpenAI 兼容协议（/chat/completions，支持 tool_calls）
 * - chatOnce：单次调用
 * - chatWithFailover：按目标链重试 + 降级（429/5xx 退避重试，鉴权错/模型不存在直接换目标）
 */
'use strict';

const limiter = require('./rateLimit.js');

class LlmError extends Error {
  constructor(message, status, body) {
    super(message);
    this.name = 'LlmError';
    this.status = status;
    this.body = body;
  }
}

function sleep(ms) {
  return new Promise(r => setTimeout(r, ms));
}

/**
 * 单次 chat.completions 调用
 * @param {object} config { baseURL, apiKey, model, provider? }
 * @param {Array} messages OpenAI messages 数组
 * @param {Array} tools  OpenAI tools (function-calling)
 * @param {number} timeoutMs 默认 30s
 * @returns {object} choices[0].message
 */
async function chatOnce(config, messages, tools, timeoutMs = 30000, opts = {}) {
  if (!config || !config.apiKey) {
    throw new LlmError('尚未配置 API Key，请在项目根目录 .env 中填写 ZHIPU_API_KEY。', 401);
  }
  const baseURL = (config.baseURL || 'https://api.openai.com/v1').replace(/\/+$/, '');
  const url = baseURL + '/chat/completions';

  const body = {
    model: config.model || 'gpt-4o-mini',
    messages: messages,
    temperature: 0.2
  };
  if (tools && tools.length) {
    body.tools = tools;
    body.tool_choice = opts.toolChoice || 'auto';
  }

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);

  let res;
  try {
    res = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': 'Bearer ' + config.apiKey
      },
      body: JSON.stringify(body),
      signal: ctrl.signal
    });
  } catch (e) {
    clearTimeout(timer);
    if (e.name === 'AbortError') {
      throw new LlmError('请求 LLM 超时（' + timeoutMs + 'ms）', 504);
    }
    throw new LlmError('网络错误：' + (e.message || e), 502);
  }
  clearTimeout(timer);

  const text = await res.text();
  let json;
  try { json = JSON.parse(text); } catch (_) { json = { raw: text }; }

  if (!res.ok) {
    const msg = json && (json.error && json.error.message || json.message) || text.slice(0, 300);
    throw new LlmError('LLM 返回错误：' + msg, res.status, json);
  }

  if (!json.choices || !json.choices[0]) {
    throw new LlmError('LLM 返回结构异常：缺少 choices', 502, json);
  }
  return json.choices[0].message;
}

/** 把 delta.tool_calls 分片按 index 合并成完整 tool_calls */
function mergeToolChunks(map, list) {
  for (const tc of list) {
    const i = (tc.index !== undefined && tc.index !== null) ? tc.index : (map.size ? map.size - 1 : 0);
    if (!map.has(i)) {
      map.set(i, { id: tc.id || ('call_' + i), type: 'function', function: { name: '', arguments: '' } });
    }
    const slot = map.get(i);
    if (tc.id) slot.id = tc.id;
    const fn = tc.function || {};
    if (fn.name) slot.function.name += fn.name; // 少数厂商会把函数名也切片下发
    if (fn.arguments) {
      slot.function.arguments += (typeof fn.arguments === 'string') ? fn.arguments : JSON.stringify(fn.arguments);
    }
  }
}

/**
 * 流式 chat.completions 调用：边收边回调
 * @param {object} config { baseURL, apiKey, model }
 * @param {Array} messages
 * @param {Array} tools
 * @param {object} opts { timeoutMs, onDelta(text), onThinking(text), signal }
 * @returns {object} 汇总后的 message（content / reasoning_content / tool_calls）
 */
async function chatStreamOnce(config, messages, tools, opts = {}) {
  if (!config || !config.apiKey) {
    throw new LlmError('尚未配置 API Key，请在项目根目录 .env 中填写 ZHIPU_API_KEY。', 401);
  }
  const { timeoutMs = 60000, onDelta, onThinking, onUsage, signal, toolChoice } = opts;
  const baseURL = (config.baseURL || 'https://api.openai.com/v1').replace(/\/+$/, '');
  const url = baseURL + '/chat/completions';

  const body = {
    model: config.model || 'gpt-4o-mini',
    messages: messages,
    temperature: 0.2,
    stream: true,
    // 让上游在最后一个 chunk 带回 usage，用于统计每轮 token 消耗
    stream_options: { include_usage: true }
  };
  if (tools && tools.length) {
    body.tools = tools;
    body.tool_choice = toolChoice || 'auto';
  }

  const ctrl = new AbortController();
  let timer = null;
  const arm = () => { clearTimeout(timer); timer = setTimeout(() => ctrl.abort(), timeoutMs); };
  const release = () => {
    clearTimeout(timer);
    if (signal && onExternalAbort) signal.removeEventListener('abort', onExternalAbort);
  };
  let onExternalAbort = null;
  arm();
  if (signal) {
    if (signal.aborted) { release(); throw new LlmError('已取消', 499); }
    onExternalAbort = () => ctrl.abort();
    signal.addEventListener('abort', onExternalAbort);
  }

  let res;
  try {
    res = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': 'Bearer ' + config.apiKey,
        'Accept': 'text/event-stream'
      },
      body: JSON.stringify(body),
      signal: ctrl.signal
    });
  } catch (e) {
    release();
    if (signal && signal.aborted) throw new LlmError('已取消', 499);
    if (e.name === 'AbortError') throw new LlmError('请求 LLM 超时（' + timeoutMs + 'ms 无响应）', 504);
    throw new LlmError('网络错误：' + (e.message || e), 502);
  }

  if (!res.ok) {
    release();
    const text = await res.text().catch(() => '');
    let json;
    try { json = JSON.parse(text); } catch (_) { json = { raw: text }; }
    const msg = (json && (json.error && json.error.message || json.message)) || text.slice(0, 300);
    throw new LlmError('LLM 返回错误：' + msg, res.status, json);
  }

  // 少数网关忽略 stream:true，直接回整包 JSON，这里兼容一下
  const ctype = String(res.headers.get('content-type') || '');
  if (!/event-stream/i.test(ctype)) {
    const text = await res.text();
    release();
    let json;
    try { json = JSON.parse(text); } catch (_) { throw new LlmError('LLM 返回结构异常（非 JSON）', 502, { raw: text.slice(0, 300) }); }
    if (!json.choices || !json.choices[0]) throw new LlmError('LLM 返回结构异常：缺少 choices', 502, json);
    const msg = json.choices[0].message || {};
    if (json.usage && onUsage) onUsage(json.usage);
    if (msg.reasoning_content && onThinking) onThinking(msg.reasoning_content);
    if (msg.content && onDelta) onDelta(msg.content);
    return msg;
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder('utf-8');
  const toolMap = new Map();
  let buf = '';
  let content = '';
  let reasoning = '';

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      arm();
      buf += decoder.decode(value, { stream: true });

      let idx;
      while ((idx = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, idx).replace(/\r$/, '');
        buf = buf.slice(idx + 1);
        if (!line.startsWith('data:')) continue;
        const payload = line.slice(5).trim();
        if (!payload) continue;
        if (payload === '[DONE]') continue;

        let json;
        try { json = JSON.parse(payload); } catch (_) { continue; }
        // usage chunk 不带 choices，必须在校验 choice 之前取
        if (json.usage && onUsage) onUsage(json.usage);
        const choice = json.choices && json.choices[0];
        if (!choice) continue;
        const d = choice.delta || choice.message || {};

        if (d.reasoning_content) {
          reasoning += d.reasoning_content;
          if (onThinking) onThinking(d.reasoning_content);
        }
        if (d.content) {
          content += d.content;
          if (onDelta) onDelta(d.content);
        }
        if (d.tool_calls) mergeToolChunks(toolMap, d.tool_calls);
      }
    }
  } catch (e) {
    release();
    if (signal && signal.aborted) throw new LlmError('已取消', 499);
    if (e.name === 'AbortError') throw new LlmError('LLM 流式响应中断（超时）', 504);
    throw new LlmError('LLM 流式读取失败：' + (e.message || e), 502);
  }
  release();

  const toolCalls = Array.from(toolMap.values()).filter(t => t.function && t.function.name);
  return {
    role: 'assistant',
    content: content,
    reasoning_content: reasoning,
    tool_calls: toolCalls.length ? toolCalls : undefined
  };
}

/**
 * 错误分类：决定是重试、换目标，还是直接失败
 * @returns {'retry'|'switch'|'fatal'}
 */
function classifyError(err) {
  const status = err && err.status;
  if (status === 401 || status === 403) return 'switch'; // 鉴权失败，重试无意义
  if (status === 429 || status >= 500) return 'retry';  // 限流 / 服务异常 / 超时 / 网络
  if (status === 400) {
    const body = err.body || {};
    const code = body.error && body.error.code;
    const msg = String(err.message || '');
    if (code === '1211' || /model/i.test(msg) && /(not\s*found|not\s*exist|not\s*support|不存在|不支持|未找到)/i.test(msg)) {
      return 'switch'; // 模型名不存在 / 未开通，换下一个模型
    }
    return 'fatal'; // 其它 400 是请求本身有问题，降级也没用
  }
  return 'retry';
}

/** 给前端展示的简短原因 */
function reasonText(err) {
  const status = err && err.status;
  if (status === 429) return '访问量过大';
  if (status === 504) return '请求超时';
  if (status >= 500) return '服务异常';
  if (status === 502) return '网络错误';
  return '调用失败(' + (status || 'ERR') + ')';
}

function allFailedError(failures, targets) {
  const detail = failures.map(f => `${f.model} ${f.status}${f.reason ? '(' + f.reason + ')' : ''}`).join('；');
  return new LlmError(
    `所有模型当前都不可用（尝试了 ${targets.length} 个目标 / ${failures.length} 次请求）：${detail}`,
    503
  );
}

/**
 * 带重试与降级链的调用
 * @param {Array} targets [{ provider, baseURL, apiKey, model }]
 * @param {Array} messages
 * @param {Array} tools
 * @param {object} opts { timeoutMs, maxAttemptsPerTarget, baseDelayMs, jitter, totalBudgetMs, onRetry, sleepFn,
 *                        stream, onDelta, onThinking, signal }
 * @returns {object} choices[0].message
 */
async function chatWithFailover(targets, messages, tools, opts = {}) {
  const {
    timeoutMs = 30000,
    maxAttemptsPerTarget = 2,
    baseDelayMs = 1200,
    jitter = 0.25,
    // 总预算要覆盖「流式超时 × 重试」再留一次换目标的机会，否则慢模型会把整条降级链耗死
    totalBudgetMs = 150000,
    maxCalls = Number(process.env.LLM_MAX_CALLS) || 8,
    onRetry,
    sleepFn = sleep,
    stream = false,
    onDelta,
    onThinking,
    onUsage,
    toolChoice,
    signal
  } = opts;

  if (!targets || !targets.length) {
    throw new LlmError('尚未配置任何模型，请在项目根目录 .env 中填写 ZHIPU_API_KEY。', 401);
  }

  const startedAt = Date.now();
  const failures = [];
  let calls = 0;

  for (let ti = 0; ti < targets.length; ti++) {
    const target = targets[ti];
    let throttleRetries = 0; // 账户级限流后「冷却 + 重试同一目标」的次数

    for (let attempt = 1; attempt <= maxAttemptsPerTarget; attempt++) {
      const elapsed = Date.now() - startedAt;
      if (elapsed > totalBudgetMs) {
        throw allFailedError(failures, targets);
      }
      // 单请求调用预算：一个用户提问最多打这么多次上游，防止降级链×重试把额度吃光
      if (calls >= maxCalls) {
        failures.push({ model: 'budget', status: 'BUDGET', reason: `单请求已达 ${maxCalls} 次调用上限` });
        throw allFailedError(failures, targets);
      }

      // 全局令牌桶 + 并发槽 + 429 冷却：排队超时就快速失败，不让用户无限等
      let release = null;
      try {
        release = await limiter.acquire({ signal });
      } catch (le) {
        if (le && le.status === 499) throw new LlmError('已取消', 499);
        throw new LlmError(le && le.message || '上游限流', 429);
      }
      calls++;

      // 已经流出了可见内容就不再重试/换目标，否则前端会看到重复的半截回答
      let emitted = false;

      try {
        if (!stream) {
          const out = await chatOnce(target, messages, tools, timeoutMs, { toolChoice });
          limiter.reportOk();
          return out;
        }
        const out = await chatStreamOnce(target, messages, tools, {
          timeoutMs: Math.max(timeoutMs, 60000),
          signal,
          toolChoice,
          onThinking: (t) => { if (onThinking) onThinking(t); },
          onDelta: (t) => { emitted = true; if (onDelta) onDelta(t); },
          onUsage: (u) => {
            if (!onUsage) return;
            onUsage(Object.assign({ provider: target.provider, model: target.model }, u));
          }
        });
        limiter.reportOk();
        return out;
      } catch (e) {
        const err = e instanceof LlmError ? e : new LlmError(String(e && e.message || e), 500);
        const kind = classifyError(err);

        // 用户主动停止，或已输出内容后中断：直接失败，不重试
        if (err.status === 499 || (signal && signal.aborted)) throw err;
        if (emitted) throw err;

        failures.push({ model: `${target.provider}:${target.model}`, status: err.status || 'ERR', reason: reasonText(err) });

        if (kind === 'fatal') throw err;

        // 429：交给全局冷却。智谱 1302 是「账户级速率限制」，换模型没用（同账号共享配额），
        // 冷却后重试同一目标；1305 等是「单模型访问量过大」，直接换下一个目标。
        if (err.status === 429) {
          const code = String(err.body && err.body.error && err.body.error.code || '');
          const accountLevel = code === '1302';
          const ms = limiter.report429({ retryAfterMs: err.retryAfterMs });
          if (onRetry) {
            onRetry({
              provider: target.provider,
              model: target.model,
              attempt: attempt + 1,
              delayMs: ms,
              throttled: true,
              reason: accountLevel
                ? `账户级限流，冷却 ${Math.round(ms / 1000)} 秒后重试`
                : `上游限流，全局冷却 ${Math.round(ms / 1000)} 秒`
            });
          }
          if (accountLevel && throttleRetries < 2) {
            throttleRetries++;
            attempt--; // 不消耗本目标的重试次数，冷却等待由 acquire 负责
            continue;
          }
          break;
        }

        const isLastAttempt = attempt >= maxAttemptsPerTarget;
        // 鉴权错 / 模型不存在 / 本目标次数用尽 → 换下一个目标
        if (kind === 'switch' || isLastAttempt) break;

        const delayMs = Math.round(baseDelayMs * Math.pow(2, attempt - 1) * (1 + (Math.random() * 2 - 1) * jitter));
        if (onRetry) {
          onRetry({
            provider: target.provider,
            model: target.model,
            attempt: attempt + 1,
            delayMs,
            reason: reasonText(err)
          });
        }
        // 预算不够再退避：不空等，直接换下一个目标（原来在这里直接抛错，等于放弃整条降级链）
        if (Date.now() - startedAt + delayMs > totalBudgetMs) break;
        await sleepFn(delayMs);
      } finally {
        if (release) release();
      }
    }
  }

  throw allFailedError(failures, targets);
}

// 兼容旧调用方
const chat = chatOnce;

module.exports = { chat, chatOnce, chatStreamOnce, chatWithFailover, classifyError, LlmError };
