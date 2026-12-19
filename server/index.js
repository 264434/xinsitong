/**
 * 薪事通 Harness Agent 后端
 * - POST /api/config    {baseURL, apiKey, model} 存入内存
 * - POST /api/chat     {messages}  SSE 流式返回 Agent 推理过程 + 最终回答
 * - GET  /             web/index.html
 */
'use strict';

const fs = require('fs');
const path = require('path');
const express = require('express');
const { chatWithFailover, LlmError } = require('./llm.js');
const tools = require('./tools/index.js');
const askUserTool = require('./tools/askUser.js');
const { buildStaticPrompt, cityTableHint } = require('./prompt.js');
const { createQueue } = require('./queue.js');
const { buildTargets, summarize } = require('./providers.js');
const context = require('./context.js');
const slotLib = require('./slots.js');
const metrics = require('./metrics.js');
const resultStore = require('./rag/resultStore.js');
const prefs = require('./prefs.js');
const health = require('./health.js');
const tasks = require('./tasks.js');
const usage = require('./usage.js');
const limiter = require('./rateLimit.js');
const threadStore = require('./threadStore.js');
const faults = require('./faults.js');
const archive = require('./archive.js');
const verify = require('./verify.js');
const cityStore = require('./rag/cityStore.js');
const coverage = require('./rag/coverage.js');
// 计算内核消费真源 data/cities：启动即覆盖，避免参数两处存
require('./rag/engineSync.js').apply();
const summarizer = require('./summarize.js');
const paramsIndex = require('./rag/paramsIndex.js');

// 读取项目根目录的 .env：Key 只留在本机进程里，不引入额外依赖
(function loadEnv() {
  const envPath = path.join(__dirname, '..', '.env');
  if (!fs.existsSync(envPath)) return;
  for (const line of fs.readFileSync(envPath, 'utf8').split(/\r?\n/)) {
    const t = line.trim();
    if (!t || t.startsWith('#')) continue;
    const i = t.indexOf('=');
    if (i <= 0) continue;
    const key = t.slice(0, i).trim();
    const val = t.slice(i + 1).trim().replace(/^["']|["']$/g, '');
    if (process.env[key] === undefined) process.env[key] = val;
  }
})();

const app = express();
app.use(express.json({ limit: '256kb' }));
// 允许本地 file:// 页面（Origin: null）调用，方便直接双击打开薪事通原版
app.use((req, res, next) => {
  res.set('Access-Control-Allow-Origin', '*');
  res.set('Access-Control-Allow-Headers', 'Content-Type');
  res.set('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  if (req.method === 'OPTIONS') return res.end();
  next();
});
app.use(express.static(path.join(__dirname, '..', 'web')));
app.use('/vendor', express.static(path.join(__dirname, '..', 'vendor')));
app.use('/assets', express.static(path.join(__dirname, '..', 'vendor', 'xinsitong', 'assets')));
app.use('/exports', express.static(process.env.EXPORT_DIR || path.join(__dirname, '..', 'data', 'exports')));
// 开场页 intro.html 与 three.min.js 实际位于 vendor/xinsitong，
// 但为与线上根目录部署保持同一路径（/intro.html），这里做转发
app.get('/intro.html', (req, res) => res.sendFile(path.join(__dirname, '..', 'vendor', 'xinsitong', 'intro.html')));
app.get('/three.min.js', (req, res) => res.sendFile(path.join(__dirname, '..', 'vendor', 'xinsitong', 'three.min.js')));

// ---- GitHub 本地授权：token 只落本机 data/secret，不进版本库、不回传前端 ----
const GITHUB_TOKEN_FILE = path.join(__dirname, '..', 'data', 'secret', 'github-token.txt');
const GH_HEADERS = (token) => ({ Authorization: 'Bearer ' + token, 'User-Agent': 'xinsitong-local', Accept: 'application/vnd.github+json' });

function readGithubToken() {
  try { return fs.readFileSync(GITHUB_TOKEN_FILE, 'utf8').trim(); } catch (e) { return ''; }
}

app.get('/api/github/status', async (req, res) => {
  const token = readGithubToken();
  if (!token) return res.json({ ok: true, authorized: false });
  try {
    const r = await fetch('https://api.github.com/user', { headers: GH_HEADERS(token) });
    if (!r.ok) return res.json({ ok: true, authorized: false, reason: 'token 已失效（HTTP ' + r.status + '）' });
    const u = await r.json();
    res.json({ ok: true, authorized: true, login: u.login, avatar: u.avatar_url, scopes: r.headers.get('x-oauth-scopes') || '' });
  } catch (e) {
    res.json({ ok: true, authorized: false, reason: '网络错误：' + e.message });
  }
});

app.post('/api/github/token', async (req, res) => {
  const token = String((req.body && req.body.token) || '').trim();
  if (!/^(gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})$/.test(token)) {
    return res.status(400).json({ ok: false, error: 'Token 格式不对，应以 ghp_ 或 github_pat_ 开头' });
  }
  try {
    const r = await fetch('https://api.github.com/user', { headers: GH_HEADERS(token) });
    if (!r.ok) return res.status(400).json({ ok: false, error: 'GitHub 校验失败（HTTP ' + r.status + '），请检查 token 是否有效/过期' });
    const u = await r.json();
    fs.mkdirSync(path.dirname(GITHUB_TOKEN_FILE), { recursive: true });
    fs.writeFileSync(GITHUB_TOKEN_FILE, token + '\n', { mode: 0o600 });
    res.json({ ok: true, login: u.login, scopes: r.headers.get('x-oauth-scopes') || '' });
  } catch (e) {
    res.status(500).json({ ok: false, error: '网络错误：' + e.message });
  }
});

// 环境变量里的 Key 优先级最高（.env 或系统环境变量），前端拿不到明文
const ENV_KEY = process.env.ZHIPU_API_KEY || process.env.LLM_API_KEY || '';

// 降级目标链：智谱主模型 → 智谱备用模型 → 跨厂商兜底（配了 Key 才有）
const envTargets = buildTargets(process.env);

// 页面手动配置（仅在没有 .env 时生效）
let memConfig = {
  baseURL: process.env.LLM_BASE_URL || 'https://open.bigmodel.cn/api/paas/v4',
  apiKey: '',
  model: process.env.LLM_MODEL || 'glm-4.5-flash'
};

// 当前可用的目标链：环境变量优先，其次页面手动配置（单目标）
function currentTargets() {
  if (envTargets.length) return envTargets;
  if (!memConfig.apiKey) return [];
  return [{ provider: 'manual', baseURL: memConfig.baseURL, apiKey: memConfig.apiKey, model: memConfig.model }];
}

// 并发队列：智谱 GLM-4-Flash 限 30 并发，留余量给 tool 调用和突发
// 单用户 LLM 调用一轮是 2-3 次，所以实际并发槽要远小于 30
// 并发上限可配：AGENT_CONCURRENCY 别超过上游配额（智谱 GLM-4-Flash 为 30）
const CONCURRENCY = Number(process.env.AGENT_CONCURRENCY) || 5;
const chatQueue = createQueue({ concurrency: CONCURRENCY, maxQueue: 50 });

// 是否已经进过工作台：持久化到 data/state.json
// 目的：薪事通首页刷新时直接留在工作界面，不再每次回到开场页
const statePath = path.join(__dirname, '..', 'data', 'state.json');
let appState = { visited: false };
try {
  if (fs.existsSync(statePath)) {
    appState = Object.assign(appState, JSON.parse(fs.readFileSync(statePath, 'utf8')) || {});
  }
} catch (e) {}
function saveState() {
  try {
    fs.mkdirSync(path.dirname(statePath), { recursive: true });
    fs.writeFileSync(statePath, JSON.stringify(appState, null, 2));
  } catch (e) {}
}

app.get('/api/visited', (req, res) => {
  res.json({ seen: !!appState.visited });
});

app.post('/api/visited', (req, res) => {
  const body = req.body || {};
  if (body.seen === false) {
    appState.visited = false;
  } else {
    appState.visited = true;
  }
  saveState();
  res.json({ ok: true, seen: !!appState.visited });
});

function markVisited() {
  if (appState.visited) return;
  appState.visited = true;
  saveState();
}

app.post('/api/config', (req, res) => {
  const { baseURL, apiKey, model } = req.body || {};
  // 已配置环境变量时，忽略页面传来的 Key，避免被覆盖
  if (baseURL && !ENV_KEY) memConfig.baseURL = baseURL;
  if (apiKey !== undefined && apiKey !== '' && !ENV_KEY) memConfig.apiKey = apiKey;
  if (model && !ENV_KEY) memConfig.model = model;
  const t = currentTargets();
  res.json({ ok: true, model: t.length ? t[0].model : memConfig.model, hasKey: t.length > 0 });
});

app.get('/api/config', (req, res) => {
  // 只回是否存在 Key，绝不回 Key 本身
  const t = currentTargets();
  res.json({
    baseURL: t.length ? t[0].baseURL : memConfig.baseURL,
    model: t.length ? t[0].model : memConfig.model,
    hasKey: t.length > 0,
    keySource: ENV_KEY ? 'env' : (memConfig.apiKey ? 'manual' : 'none'),
    fallbacks: t.slice(1).map(x => `${x.provider}:${x.model}`)
  });
});

// 历史测算结果清单（业务 store）：用户问了什么 + 算出什么
// GET /api/results?city=cn530100&limit=20&days=7
app.get('/api/results', (req, res) => {
  const items = resultStore.list({
    cityKey: req.query.city || '',
    limit: Number(req.query.limit) || 50,
    days: Number(req.query.days) || 7
  });
  res.json({ count: items.length, items });
});

// 用户偏好：默认缴费基数档位、公积金比例、回答风格（单用户，存 data/prefs.json）
app.get('/api/prefs', (req, res) => {
  res.json({ prefs: prefs.load(), hint: prefs.hint() });
});

app.post('/api/prefs', (req, res) => {
  const r = prefs.save(req.body || {});
  if (r.error) return res.status(400).json(r);
  res.json(r);
});

// 健康检查：底座（城市数据/基线/模型配置/磁盘）全绿才 200，否则 503
app.get('/api/health', (req, res) => {
  const r = health.run();
  res.status(r.ok ? 200 : 503).json(r);
});

/**
 * 异步长任务：导出飞书、批量测算这类慢动作入队执行，提交即返回 taskId。
 * 任务执行器按类型注册（export:feishu 由工具模块自己注册，批量测算需要 tools.dispatch，故放这里）。
 */
tasks.register('calc:batch', async (p) => {
  const keys = Array.isArray(p.cityKeys) ? p.cityKeys : [];
  if (!keys.length) throw Object.assign(new Error('cityKeys 不能为空'), { code: 'BAD_TASK' });
  if (keys.length > 200) throw Object.assign(new Error('一次最多 200 个城市'), { code: 'BAD_TASK' });
  const items = keys.map(k => {
    const r = tools.dispatch('calcSalary', {
      cityKey: k,
      grossMonthly: p.grossMonthly,
      socialBaseMode: p.socialBaseMode
    });
    return r && r.error ? { cityKey: k, ok: false, error: r.error, code: r.code } : { cityKey: k, ok: true, result: r };
  });
  return { count: items.length, ok: items.filter(x => x.ok).length, items };
});

app.post('/api/tasks', (req, res) => {
  const r = tasks.submit(req.body || {});
  if (r.error) return res.status(400).json(r);
  res.status(202).json(r);
});

app.get('/api/tasks/:id', (req, res) => {
  const t = tasks.get(String(req.params.id || ''));
  if (!t) return res.status(404).json({ error: '没有这个任务（进程重启后仍可凭任务文件查到，除非被清理）' });
  res.json(t);
});

app.get('/api/queue', (req, res) => {
  // limiter：上游令牌桶与 429 冷却状态（cooldownMs > 0 表示正在限流等待）
  res.json(Object.assign({}, chatQueue.stats(), { limiter: limiter.stats() }));
});

// 上下文与并发观测：最近 200 次问答的 token / 耗时 / 轮数
app.get('/api/metrics', (req, res) => {
  res.json(Object.assign({ queue: chatQueue.stats(), limiter: limiter.stats() }, metrics.snapshot()));
});

// 凭 runId 回放一次运行：事件（第几轮、哪个工具、什么参数）+ 指标 + 错误
app.get('/api/runs/:runId', (req, res) => {
  const runId = String(req.params.runId || '');
  const threadId = threadStore.findRun(runId);
  if (!threadId) return res.status(404).json({ error: '没有这个 run 的记录' });
  const all = threadStore.load(threadId);
  const events = all.filter(e => e.runId === runId);
  const st = threadStore.rebuild(all);
  res.json({
    runId,
    threadId,
    metrics: metrics.get(runId),
    status: st.status,
    round: st.round,
    events: events.length ? events : all
  });
});

// 知识库健康度：城市覆盖率、待采集队列、口径过期城市
app.get('/api/knowledge/status', (req, res) => {
  const coverage = require('./rag/coverage.js');
  const kb = require('./rag/knowledgeStatus.js');
  const s = coverage.summary();
  const health = kb.build();
  res.json({
    registry: s,
    // 健康度：过期口径 / 派生字段 / 待审变更 / 同步进度
    health: {
      stale: health.stale,
      derivedCount: health.derived.length,
      pendingReview: health.pendingReview,
      sync: health.sync
    },
    stale: cityStore.status(),
    collection: coverage.collectionQueue().map(g => ({
      province: g.province, count: g.count, priority: g.priority,
      provincePolicy: g.provincePolicy ? g.provincePolicy.min + '-' + g.provincePolicy.max : null
    })),
    sample: {
      official: coverage.lookup('深圳'),
      partial: coverage.lookup('茂名'),
      missing: coverage.lookup('拉萨')
    }
  });
});

// 把原 /api/chat 的处理逻辑提取成独立函数，方便队列调度
// 事件协议（SSE）：
//   round     { r }                 一轮开始
//   thinking  { r, t }              推理增量
//   delta     { r, t }              正文增量
//   tool_start{ name, args }        工具开始
//   tool_end  { name, result }      工具结束
//   retry     { model, attempt, ... } 降级重试提示
//   final     { content, r }        该轮最终文本（便于整体替换/兼容旧客户端）
//   done      { ok, rounds }
async function runAgent(history, send, signal, opts) {
  const toolSchemas = (opts && opts.allowTools === false) ? [] : tools.listSchemas();
  // 写类工具的「本次对话」计数从零开始
  tools.beginRun();
  const targets = currentTargets();
  if (!targets.length) {
    throw new LlmError('尚未配置 API Key，请在项目根目录 .env 中填写 ZHIPU_API_KEY。', 401);
  }
  const MAX_ROUNDS = 6;

  // 上下文精细化：稳定前缀 + 槽位状态（每轮刷新在 system 尾部，不破坏前缀）
  const slot = slotLib.create();
  const sysStatic = (opts && opts.systemStatic)
    || (history[0] && history[0].role === 'system' ? history[0].content : '')
    || buildStaticPrompt(tools.hintsText());
  const cityHint = (opts && opts.cityHint) || '';
  const paramHint = (opts && opts.paramHint) || '';
  const memo = (opts && opts.memo) || '';
  const refreshSystem = () => {
    if (!history[0] || history[0].role !== 'system') return;
    // 摘要 + 槽位 + 城市参数卡 + 城市表，顺序固定，保证前缀尽量稳定
    // 城市一旦确定就停止下发城市表，省下来的 token 是纯收益
    const dyn = [
      memo,
      (opts && opts.resultHint) || '',
      slot.render(),
      paramHint,
      slot.state.cityKey ? '' : cityHint
    ].filter(Boolean).join('\n\n');
    history[0].content = dyn ? sysStatic + '\n\n' + dyn : sysStatic;
  };

  // checkpoint：每次关键动作追加一行，断流后可重放；写盘失败不影响主流程
  const thread = (opts && opts.thread) || null;
  const cp = (evt) => {
    if (!thread || !thread.id) return;
    threadStore.append(thread.id, thread.runId ? Object.assign({ runId: thread.runId }, evt) : evt);
  };

  const stat = { startedAt: Date.now(), rounds: 0, promptTokens: 0, completionTokens: 0, toolCalls: 0, retries: 0, model: '', estimated: false };
  // 429 是按进程累计的，单次运行的条数用「开始/结束差值」近似（并发下只作趋势参考）
  const rateBefore = limiter.stats().rateLimited;
  // 业务结果：本轮最后一次成功测算 + 是否反问过，用于落库成结果清单
  let lastCalc = null;
  let asked = false;
  let emptyRetried = false;
  let verifyRetried = false;
  let lastTool = null;

  try {
    for (let round = 0; round < MAX_ROUNDS; round++) {
      if (signal && signal.aborted) throw new LlmError('已取消', 499);
      stat.rounds = round + 1;
      if (thread) thread.round = round;
      send('round', { r: round });

      let msg;
      try {
        msg = await chatWithFailover(targets, history, toolSchemas, {
          stream: true,
          signal,
          // 第一轮强制走工具：glm-4.5-flash 默认会把「缺城市/要做选择」写成正文列表，
          // 逼它调 askUser 才能拿到可点选项卡片（已实测：required 下会正确调 askUser 或 calcSalary）
          // 续跑时不强制：断点里已有工具结果，再逼一次只会白白多算一轮
          toolChoice: (round === 0 && toolSchemas.length && !(opts && opts.thread && opts.thread.resumed)) ? 'required' : 'auto',
          onRetry: (r) => { stat.retries++; send('retry', r); },
          onThinking: (t) => send('thinking', { r: round, t }),
          onDelta: (t) => send('delta', { r: round, t }),
          onUsage: (u) => {
            stat.promptTokens += u.prompt_tokens || 0;
            stat.completionTokens += u.completion_tokens || 0;
            if (u.model) stat.model = u.model;
          }
        });
      } catch (e) {
        if (e instanceof LlmError) throw e;
        throw new LlmError(String(e && e.message || e), 500);
      }

      if (msg.tool_calls && msg.tool_calls.length) {
        // 先落 checkpoint 再执行工具：即使工具执行到一半进程没了，也知道当时要干什么
        cp({
          t: 'assistant_tool_call',
          round,
          content: msg.content || '',
          calls: msg.tool_calls.map(tc => {
            let a = {};
            try { a = tc.function && tc.function.arguments ? JSON.parse(tc.function.arguments) : {}; }
            catch (e) { a = {}; }
            return { id: tc.id, name: tc.function && tc.function.name, arguments: a };
          })
        });
        history.push({
          role: 'assistant',
          content: msg.content || '',
          tool_calls: msg.tool_calls
        });

        for (const tc of msg.tool_calls) {
          const name = tc.function && tc.function.name;
          let args = {};
          try { args = tc.function.arguments ? JSON.parse(tc.function.arguments) : {}; }
          catch (e) { args = { _parse_error: e.message, raw: tc.function.arguments }; }

          if (name === 'askUser') {
            asked = true;
            cp({ t: 'final', round, content: args.question || '', ask: true });
            cp({ t: 'done' });
            send('ask', {
              question: args.question || '还需要补充一点信息',
              options: Array.isArray(args.options) ? args.options.slice(0, 3) : []
            });
            send('done', { ok: true, asked: true });
            return;
          }

          send('tool_start', { name, args });

          // 工具入参是可信的结构化信息，直接吸收进槽位
          slot.merge(args);
          refreshSystem();
          stat.toolCalls++;

          let result;
          try {
            // 部分工具是异步的（如导出飞书文档），统一 await
            result = await tools.dispatch(name, args);
          } catch (e) {
            // 结构化错误：告诉模型「哪个参数 / 期望什么 / 下一步怎么改」，比一句报错更容易自愈
            result = {
              error: String(e && e.message || e),
              code: 'TOOL_THROW',
              param: '',
              expected: '参数符合该工具 schema',
              got: '',
              hint: '检查参数后最多重试一次，不要重复同样的调用'
            };
          }

          if (name === 'calcSalary' && result && !result.error && result.summary) {
            lastCalc = { args, result };
          }
          // 留一份完整结果，供正文「数字核对」比对
          if (result && !result.error) lastTool = { name, args, result };
          send('tool_end', { name, result });

          // 回灌上下文时用投影后的精简结果，卡片仍用完整 result
          const projected = context.projectTool(name, result);
          context.pushToolResult(history, tc.id, projected);
          cp({ t: 'tool_result', round, id: tc.id, result: projected });
        }
        continue;
      }

      // 空回答守卫：本该调工具的一轮却只吐了几个字（实测出现过「\n我来」被当成最终答案）
      const textOut = String(msg.content || '').trim();
      if (toolSchemas.length && textOut.length < 20) {
        if (round === 0 && !emptyRetried) {
          emptyRetried = true;
          send('retry', {
            model: 'guard',
            attempt: 2,
            delayMs: 0,
            reason: '首轮没有调用工具且正文过短，重试这一轮'
          });
          continue;
        }
        const err = new LlmError('模型返回了空回答，可以点「继续上次回答」重试', 502);
        err.code = 'EMPTY_ANSWER';
        throw err;
      }

      // 数字核对：工具算出来的金额，不允许在正文里被改写或估算
      if (lastTool && toolSchemas.length) {
        const v = verify.check(textOut, { args: lastTool.args, result: lastTool.result });
        if (!v.ok) {
          cp({ t: 'verify', round, ok: false, mismatches: v.mismatches });
          if (!verifyRetried) {
            verifyRetried = true;
            send('verify', { ok: false, mismatches: v.mismatches, action: 'retry' });
            history.push({
              role: 'user',
              content: '（系统自动核对，非用户发言）' + verify.hintText(v.mismatches, lastTool.result)
            });
            continue;
          }
          // 第二次仍不一致：放行但不静默，明确告知用户以计算结果为准
          send('verify', { ok: false, mismatches: v.mismatches, action: 'warn' });
        } else if (v.checked) {
          cp({ t: 'verify', round, ok: true, checked: v.checked });
          send('verify', { ok: true, checked: v.checked });
        }
      }

      send('final', { content: msg.content || '', r: round });
      // 模型没走 askUser、却在正文里手写了 1./2./3. 让用户打字时，补一张可点选项卡
      const fallbackAsk = askUserTool.fromText(msg.content || '');
      if (fallbackAsk) send('ask', fallbackAsk);
      cp({ t: 'final', round, content: msg.content || '' });
      cp({ t: 'done' });
      send('done', { ok: true, rounds: round + 1 });
      return;
    }

    cp({ t: 'error', round: MAX_ROUNDS, status: 'MAX_ROUNDS', message: '达到最大推理轮数' });
    send('final', { content: '（Agent 已达到最大推理轮数仍未给出结论，请精简问题再问一次。）' });
    send('done', { ok: false, reason: 'max_rounds' });
  } finally {
    // 业务结果落库：无论成功/追问/报错都留痕，便于「上次算的」可追溯
    if (opts && opts.onResult) {
      try { opts.onResult({ asked, lastCalc }); } catch (e) {}
    }
    // 即使中途报错/取消也留下一条指标，便于排查
    metrics.record({
      runId: (thread && thread.runId) || '',
      threadId: (thread && thread.id) || '',
      ms: Date.now() - stat.startedAt,
      rounds: stat.rounds,
      promptTokens: stat.promptTokens,
      completionTokens: stat.completionTokens,
      toolCalls: stat.toolCalls,
      model: stat.model,
      estimated: !stat.promptTokens,
      // 滚动摘要的额外开销单独记，方便判断这笔钱花得值不值
      memoTokens: (opts && opts.memoTokens) || 0,
      memoMs: (opts && opts.memoMs) || 0
    });
    // 用量落盘：按天追加 JSONL，重启后日报仍然可查（内存 metrics 只有最近 200 条）
    usage.append({
      runId: (thread && thread.runId) || '',
      threadId: (thread && thread.id) || '',
      promptTokens: stat.promptTokens,
      completionTokens: stat.completionTokens,
      calls: stat.toolCalls,
      rounds: stat.rounds,
      retries: stat.retries,
      rateLimited: Math.max(0, limiter.stats().rateLimited - rateBefore),
      ms: Date.now() - stat.startedAt,
      model: stat.model
    });
  }
}

app.post('/api/chat', async (req, res) => {
  // SSE 头
  res.set({
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    'Connection': 'keep-alive',
    'X-Accel-Buffering': 'no'
  });
  res.flushHeaders && res.flushHeaders();

  const send = (event, data) => {
    if (res.writableEnded) return;
    res.write(`event: ${event}\n`);
    res.write(`data: ${JSON.stringify(data)}\n\n`);
  };

  // 15s 一次注释帧：防止长思考期间被代理/NAT 判定空闲断开
  const heartbeat = setInterval(() => {
    if (!res.writableEnded) res.write(': ping\n\n');
  }, 15000);
  if (heartbeat.unref) heartbeat.unref();
  const stopHeartbeat = () => clearInterval(heartbeat);

  // 前端点「停止」会断开连接，通知 Agent 立刻中止上游请求
  // 注意：必须监听 res 的 close（req 的 close 在请求体读完后就会触发）
  const ctrl = new AbortController();
  res.on('close', () => {
    stopHeartbeat();
    if (!res.writableEnded) ctrl.abort();
  });

  try {
    const userMessages = req.body && Array.isArray(req.body.messages) ? req.body.messages : [];
    markVisited(); // 真正用过 Agent 也算已进过工作台

    // checkpoint：带 threadId + resume 且上次没跑完 → 重放断点继续；否则开新会话
    const threadId = String((req.body && req.body.threadId) || '').trim() || threadStore.newId();
    let resumeState = null;
    if (req.body && req.body.resume && req.body.threadId) {
      const st = threadStore.rebuild(threadStore.load(threadId));
      if (st.resumable) resumeState = st;
    }
    const resumed = !!resumeState;
    // 一次「提问→回答」= 一个 run，用来把指标、事件、checkpoint 串成一条链
    const runId = 'run_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
    const thread = { id: threadId, round: 0, resumed, runId };
    threadStore.indexRun(runId, threadId);
    // 先下发 threadId/runId：即使后面摘要/检索耗时，前端也能立刻记住会话标识
    send('meta', { threadId, runId, resumed });
    // 续跑请求可以不带 messages（从断点恢复）；新会话必须带
    if (!resumed && !userMessages.length) {
      send('error', {
        message: (req.body && req.body.resume) ? '该会话已完成，无需续跑，请直接提问' : 'messages 不能为空',
        status: 400
      });
      stopHeartbeat();
      res.end();
      return;
    }

    // 上下文分层：稳定前缀 +（更早对话纪要）+ 城市参数卡 + 城市表 + 最近 N 轮
    const sysStatic = buildStaticPrompt(tools.hintsText());
    const cityHint = cityTableHint();
    // 知识库检索：用户这句话问到某个城市的社保/公积金基数，就把该城市参数卡直接塞进上下文，
    // 省掉「反问用户最低基数是 5521 还是 6727」这一轮
    const lastUser = userMessages.filter(m => m && m.role === 'user').pop();
    const lastUserText = lastUser ? String(lastUser.content || '') : '';
    const paramHit = lastUser ? paramsIndex.searchParams(lastUserText) : null;
    let paramHint = paramHit ? paramsIndex.cardText(paramHit.cityKey) : '';
    // 27 城之外：不直接拒绝，给省级可参考口径 + 明确缺失项
    if (!paramHint && lastUserText) {
      const cov = coverage.findCityInText(lastUserText);
      if (cov && cov.status !== 'official') {
        paramHint = coverage.partialCard(cov, coverage.neighborsOf(cov.province));
      }
    }
    // 历史测算清单：用户问「上次/再算/算过」，或重复问同一城市时才注入
    const resultHint = resultStore.hint(lastUserText, paramHit ? paramHit.cityKey : '');
    // 用户偏好：只进动态尾部（不进静态前缀），没有偏好时为空串
    const prefHint = prefs.hint();
    // 被裁掉的历史先压成一段短纪要，失败就退化成本轮纯截断
    // 续跑时不重新摘要：断点里的消息已经是压缩后的结果，再压一次纯属浪费一次调用
    let memoRes = { memo: '', tokens: 0, ms: 0 };
    if (!resumed) {
      memoRes = await summarizer.summarizeDropped(userMessages, {
        keepTurns: context.MAX_TURNS,
        targets: currentTargets(),
        model: process.env.SUMMARY_MODEL || '',
        timeoutMs: Number(process.env.SUMMARY_TIMEOUT_MS) || 5000,
        // 压缩前存档：把完整历史与「被压掉的那段」一起落盘，摘要失败也能追原文
        onDrop: (d) => archive.save(threadId, {
          messages: userMessages,
          droppedPreview: d.dropped,
          droppedTokens: d.tokens,
          droppedTurns: d.droppedTurns,
          totalTurns: d.totalTurns
        })
      });
    }
    const history = resumed
      ? [{ role: 'system', content: [sysStatic, prefHint, resultHint, paramHint, cityHint].filter(Boolean).join('\n\n') }]
        .concat(resumeState.history.slice(-12))
      : context.assemble({
        system: sysStatic,
        dynamic: [memoRes.memo, prefHint, resultHint, paramHint, cityHint].filter(Boolean).join('\n\n'),
        messages: userMessages,
        maxTurns: context.MAX_TURNS
      });

    // 用户这一问落盘，用于断点重放时还原完整链路
    if (!resumed && lastUserText) {
      threadStore.append(threadId, { t: 'user', text: lastUserText.slice(0, 500), runId });
    }

    // 入队
    const ok = chatQueue.submit(
      () => runAgent(history, send, ctrl.signal, {
        allowTools: req.body.mode !== 'chat',
        thread,
        systemStatic: sysStatic,
        cityHint,
        paramHint,
        resultHint,
        memo: memoRes.memo,
        memoTokens: memoRes.tokens,
        memoMs: memoRes.ms,
        // 结果清单落库：只存结论数字，不存模型正文，避免 store 被长文本撑爆
        onResult: (r) => {
          const q = lastUserText.slice(0, 120);
          if (r.lastCalc) {
            const { args, result } = r.lastCalc;
            resultStore.append({
              question: q,
              cityKey: args.cityKey || '',
              cityName: result.city || '',
              grossMonthly: args.grossMonthly,
              socialBaseMode: args.socialBaseMode || 'actual',
              hfRate: args.hfRate,
              baseUsed: result.baseUsed,
              firstMonthNet: result.summary.firstMonthNet,
              avgNet: result.summary.avgNet,
              yearTax: result.summary.yearTax,
              personalTotal: result.personalTotal,
              employerTotal: result.employerTotal,
              asked: false
            });
          } else if (r.asked) {
            resultStore.append({ question: q, asked: true, cityKey: paramHit ? paramHit.cityKey : '' });
          }
        }
      }),
      {
        onWait: (position) => {
          if (position > 0) send('queued', { position, message: `前方还有 ${position} 个请求，请稍候…` });
        },
        onError: (e) => {
          if (ctrl.signal.aborted) {
            // 用户主动停止：留 aborted 标记，下次可以续
            threadStore.append(threadId, { t: 'aborted', round: thread.round || 0 });
            return;
          }
          threadStore.append(threadId, {
            t: 'error',
            round: thread.round || 0,
            status: (e && e.status) || 500,
            message: String(e && e.message || e).slice(0, 200)
          });
          // 故障表：技术原文只落 checkpoint，前端只拿人话
          const u = faults.toUserText(e);
          send('error', {
            message: u.message,
            code: u.code,
            retryable: u.retryable,
            status: (e && e.status) || 500
          });
        },
        onFinally: () => { stopHeartbeat(); res.end(); }
      }
    );

    if (!ok) {
      stopHeartbeat();
      send('error', { message: '服务器繁忙，请稍后再试（队列已满）', code: 'QUEUE_FULL', retryable: true, status: 503 });
      res.end();
    }
  } catch (e) {
    stopHeartbeat();
    const u = faults.toUserText(e);
    send('error', { message: u.message, code: u.code, retryable: u.retryable, status: e && e.status || 500 });
    res.end();
  }
});

const PORT = process.env.PORT || 3000;

// 启动自检：数据/配置/磁盘不合格就直接退出，不带着坏底座起服务
const startedHealth = health.assertOrExit();

app.listen(PORT, () => {
  console.log(`[xinsitong-harness] listening on http://127.0.0.1:${PORT}`);
  if (startedHealth) {
    console.log('[xinsitong-harness] 启动自检通过：' + startedHealth.checks.map(c => `${c.name}(${c.detail})`).join(' / '));
  }
  const t = currentTargets();
  if (t.length) {
    console.log(`[xinsitong-harness] 目标链：${summarize(t)}`);
  } else {
    console.log('[xinsitong-harness] 未配置模型，请在项目根目录 .env 中填写 ZHIPU_API_KEY');
  }
  console.log(ENV_KEY
    ? '[xinsitong-harness] API Key 已从本地 .env 读取（不会返回前端）'
    : '[xinsitong-harness] 当前没有环境变量 Key，只能靠页面手动配置');
});
