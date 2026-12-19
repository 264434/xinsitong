'use strict';
/**
 * 上下文工程：分层 + 预算裁剪 + 工具结果投影
 * - 稳定层：system（静态提示）
 * - 滚动层：最近 N 轮完整原文（按整轮裁剪，保证 tool_call_id 配对不断裂）
 * - 外挂层：工具结果只回灌投影后的精简字段
 * 判据：每个重发的 token 都必须改变下一轮的决策。
 */

const offload = require('./offload.js');

// 预算（token，粗估）：8k 窗口留 1k 余量给追问
const BUDGET = {
  system: 2000,
  window: 3200,   // 滚动层
  tool: 900       // 单条工具结果
};

const MAX_TURNS = 4;

/** 中文按 1 字 1 token，ASCII 按 4 字符 1 token 粗估 */
function estTokens(input) {
  const s = String(input == null ? '' : input);
  if (!s) return 0;
  let cjk = 0;
  let ascii = 0;
  for (const ch of s) {
    if (/[\u3000-\u9fff\uff00-\uffef]/.test(ch)) cjk++;
    else ascii++;
  }
  return Math.ceil(cjk + ascii / 4);
}

/* ---------------- 工具结果投影 ---------------- */

const PROJECTORS = {
  // 测算类：只留结论数字，个人明细压成 4 个数；雇主明细可从参数复算
  calcSalary(r) {
    if (r.error) return r;
    return {
      city: r.city,
      summary: r.summary,
      personal: r.personal,
      personalTotal: r.personalTotal,
      employerTotal: r.employerTotal,
      risks: (r.risks || []).map(x => ({ level: x.level, ruleId: x.ruleId, title: x.title })),
      note: '单位五险明细与风险解释在正文里讲，勿重复贴 JSON'
    };
  },
  calcBonus(r) {
    if (r.error) return r;
    return r;
  },
  calcProbation(r) {
    if (r.error) return r;
    return r;
  },
  calcOvertime(r) {
    if (r.error) return r;
    return r;
  },
  calcSeverance(r) {
    if (r.error) return r;
    return r;
  },
  // 法条：正文只留 200 字，够用又省 token
  lookupRule(r) {
    if (r.error) return r;
    const hits = (r.hits || []).slice(0, 2).map(h => ({
      ruleId: h.ruleId,
      name: h.name,
      clause: h.clause,
      excerpt: String(h.excerpt || '').slice(0, 200),
      effective: h.effective
    }));
    return { hits };
  },
  exportReport(r) {
    return r.error ? r : { ok: true, title: r.title, url: r.url };
  },
  exportToFeishu(r) {
    return r.error ? r : { ok: true, title: r.title, url: r.url };
  }
};

/** 没写投影器的工具：超预算先卸载到文件（可回读），写盘失败才退化成截断 */
function fallbackProject(result) {
  const s = JSON.stringify(result);
  if (estTokens(s) <= BUDGET.tool) return result;
  const off = offload.put(s, { reason: 'tool_output_over_budget', tokens: estTokens(s) });
  if (off) {
    return {
      offloaded: true,
      id: off.id,
      chars: off.chars,
      preview: off.preview,
      note: '完整结果已卸载到文件，需要细节用 readOffload(id) 分片读取，不要重复调用同一个工具'
    };
  }
  return {
    truncated: true,
    preview: s.slice(0, BUDGET.tool * 3),
    note: '结果过长已截断，需要细节请重算或缩小参数范围'
  };
}

function projectTool(name, result) {
  if (!result || typeof result !== 'object') return result;
  const fn = PROJECTORS[name];
  const out = fn ? fn(result) : fallbackProject(result);
  // 二次兜底：投影后仍超预算就继续截断
  return estTokens(JSON.stringify(out)) > BUDGET.tool * 2 ? fallbackProject(out) : out;
}

/* ---------------- 按轮裁剪 ---------------- */

/**
 * 把消息切成「以 user 开头的一组」，保证 assistant.tool_calls 与 tool 结果不被拆开。
 */
function groupTurns(messages) {
  const groups = [];
  let cur = null;
  for (const m of messages || []) {
    if (!m || !m.role) continue;
    if (m.role === 'system') continue;
    if (m.role === 'user' || !cur) {
      cur = [m];
      groups.push(cur);
    } else {
      cur.push(m);
    }
  }
  return groups;
}

/**
 * 组装最终 messages：稳定层 + 滚动层
 * @param {object} o { system, dynamic, messages, maxTurns, windowBudget }
 */
function assemble(o) {
  const opts = o || {};
  const maxTurns = opts.maxTurns || MAX_TURNS;
  const sys = String(opts.system || '').trim();
  const dyn = String(opts.dynamic || '').trim();

  let groups = groupTurns(opts.messages);
  if (groups.length > maxTurns) groups = groups.slice(-maxTurns);

  const budget = (opts.windowBudget || BUDGET.window) - estTokens(dyn);
  let used = groups.reduce((a, g) => a + estTokens(g.map(m => m.content || '').join('')), 0);
  while (groups.length > 1 && used > budget) {
    const dropped = groups.shift();
    used -= estTokens(dropped.map(m => m.content || '').join(''));
  }

  return [{ role: 'system', content: dyn ? sys + '\n\n' + dyn : sys }].concat(groups.flat());
}

/** 追加一条工具结果（已投影）到工作历史 */
function pushToolResult(history, toolCallId, result) {
  history.push({
    role: 'tool',
    tool_call_id: toolCallId,
    content: JSON.stringify(result)
  });
}

module.exports = {
  BUDGET,
  MAX_TURNS,
  estTokens,
  projectTool,
  groupTurns,
  assemble,
  pushToolResult
};
