'use strict';
/**
 * 轻量运行指标：只记最近 200 次问答，用于看 token 与耗时变化。
 * 不落库、不依赖任何三方服务，进程重启即清零。
 */

const MAX = 200;
const ring = [];

function record(entry) {
  ring.push(Object.assign({ ts: Date.now() }, entry || {}));
  if (ring.length > MAX) ring.shift();
}

function pct(sorted, p) {
  if (!sorted.length) return 0;
  const i = Math.min(sorted.length - 1, Math.max(0, Math.ceil(p * sorted.length) - 1));
  return sorted[i];
}

function stat(values) {
  if (!values.length) return { avg: 0, p50: 0, p95: 0, max: 0 };
  const s = values.slice().sort((a, b) => a - b);
  const sum = s.reduce((a, b) => a + b, 0);
  return {
    avg: Math.round(sum / s.length),
    p50: Math.round(pct(s, 0.5)),
    p95: Math.round(pct(s, 0.95)),
    max: Math.round(s[s.length - 1])
  };
}

function snapshot() {
  const promptTokens = ring.map(x => x.promptTokens || 0);
  const completionTokens = ring.map(x => x.completionTokens || 0);
  return {
    count: ring.length,
    promptTokens: stat(promptTokens),
    completionTokens: stat(completionTokens),
    ms: stat(ring.map(x => x.ms || 0)),
    rounds: stat(ring.map(x => x.rounds || 0)),
    totals: {
      promptTokens: promptTokens.reduce((a, b) => a + b, 0),
      completionTokens: completionTokens.reduce((a, b) => a + b, 0),
      toolCalls: ring.reduce((a, b) => a + (b.toolCalls || 0), 0)
    },
    recent: ring.slice(-20)
  };
}

function reset() {
  ring.length = 0;
}

/** 按 runId 取单次运行的指标，用于「凭一次失败回放」 */
function get(runId) {
  if (!runId) return null;
  return ring.find(e => e.runId === runId) || null;
}

module.exports = { record, snapshot, reset, get };
