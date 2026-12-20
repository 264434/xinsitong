/**
 * Agent 聊天面板：仿 Trae 的流式渲染
 * - 思考过程实时滚动（完成后折叠为「已思考 x 秒」，可展开）
 * - 工具调用卡片（运行中 spinner → 完成，可展开参数/结果）
 * - 回答逐字流式输出 + 光标，自动跟随滚动（用户上滑则暂停）
 */
'use strict';

(function () {

const chatEl = document.getElementById('chat');
const inputEl = document.getElementById('input');
const formEl = document.getElementById('composer');

if (!chatEl || !formEl) return;

const history = [];

// 允许被其它页面（如直接双击打开的薪事通）通过 agent-embed.js 引用；
// GitHub Pages 静态站没有后端，AI 接口指向完整版后端（服务端已放行该跨域来源）
const API_BASE = window.__AGENT_API_BASE ||
  (location.hostname === '264434.github.io' ? 'https://37pvplihtf62eukggrf.traesite.cn' : '');
const api = (p) => API_BASE + p;

const TOOL_LABEL = {
  calcSalary: '测算到手工资',
  calcBonus: '对比年终奖计税',
  calcProbation: '校验试用期合规',
  calcSeverance: '计算离职补偿',
  calcOvertime: '计算加班费',
  lookupRule: '查询政策原文',
  exportReport: '导出报告',
  exportToFeishu: '导出到飞书文档'
};

/* ---------------- 小工具 ---------------- */

function esc(s) {
  return String(s == null ? '' : s).replace(/[&<>"]/g, c => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]
  ));
}

function fmt(s) {
  return s
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/\[([^\]]+)\]\((https?:[^)\s]+)\)/g, '<a href="$2" target="_blank" rel="noreferrer">$1</a>');
}

function renderTable(rows) {
  if (!rows.length) return '';
  let body = rows.slice();
  let head = '';
  if (body.length > 1 && /^\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?$/.test(body[1])) {
    head = body.shift();
    body.shift(); // 去掉分隔行
  }
  const cells = (line) => line.replace(/^\|/, '').replace(/\|$/, '').split('|').map(c => c.trim());
  let html = '<div class="md-table-wrap"><table class="md-table">';
  if (head) html += '<thead><tr>' + cells(head).map(c => '<th>' + fmt(c) + '</th>').join('') + '</tr></thead>';
  html += '<tbody>' + body.map(r => '<tr>' + cells(r).map(c => '<td>' + fmt(c) + '</td>').join('') + '</tr>').join('') + '</tbody>';
  return html + '</table></div>';
}

function mdInline(text) {
  const lines = esc(text).split('\n');
  let out = '';
  let list = null;
  let table = null;
  const closeList = () => { if (list) { out += list === 'ul' ? '</ul>' : '</ol>'; list = null; } };
  const flushTable = () => { if (table) { out += renderTable(table); table = null; } };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const t = line.trim();
    if (!t) { closeList(); flushTable(); continue; }

    if (/^\|.*\|$/.test(t)) { closeList(); (table = table || []).push(t); continue; }
    flushTable();

    let m;
    if ((m = t.match(/^(#{1,6})\s+(.+)$/))) { closeList(); out += '<div class="md-h">' + fmt(m[2]) + '</div>'; continue; }
    if (/^(-{3,}|\*{3,})$/.test(t)) { closeList(); out += '<hr class="md-hr">'; continue; }
    if ((m = line.match(/^\s*[-*+]\s+(.+)$/))) {
      if (list !== 'ul') { closeList(); out += '<ul class="md-ul">'; list = 'ul'; }
      out += '<li>' + fmt(m[1]) + '</li>'; continue;
    }
    if ((m = line.match(/^\s*(\d+)[.)]\s+(.+)$/))) {
      if (list !== 'ol') { closeList(); out += '<ol class="md-ol">'; list = 'ol'; }
      out += '<li>' + fmt(m[2]) + '</li>'; continue;
    }
    if ((m = t.match(/^&gt;\s*(.+)$/))) { closeList(); out += '<div class="md-quote">' + fmt(m[1]) + '</div>'; continue; }

    closeList();
    out += '<p class="md-p">' + fmt(t) + '</p>';
  }
  closeList();
  flushTable();
  return out;
}

function mdToHtml(src) {
  const parts = String(src || '').split('```');
  let out = '';
  for (let i = 0; i < parts.length; i++) {
    if (i % 2 === 1) {
      const seg = parts[i];
      const nl = seg.indexOf('\n');
      const lang = nl >= 0 ? seg.slice(0, nl).trim() : '';
      const code = (nl >= 0 ? seg.slice(nl + 1) : seg).replace(/\n$/, '');
      out += '<pre class="md-code"' + (lang ? ' data-lang="' + esc(lang) + '"' : '') + '><code>' + esc(code) + '</code></pre>';
    } else {
      out += mdInline(parts[i]);
    }
  }
  return out;
}

/* ---------------- 滚动跟随 ---------------- */

let stickBottom = true;
chatEl.addEventListener('scroll', () => {
  stickBottom = chatEl.scrollHeight - chatEl.scrollTop - chatEl.clientHeight < 56;
  jumpBtn.classList.toggle('show', !stickBottom);
});

function scrollDown(force) {
  if (force || stickBottom) chatEl.scrollTop = chatEl.scrollHeight;
}

const jumpBtn = document.createElement('button');
jumpBtn.type = 'button';
jumpBtn.className = 'jump-latest';
jumpBtn.innerHTML = '↓ 回到最新';
jumpBtn.addEventListener('click', () => {
  stickBottom = true;
  jumpBtn.classList.remove('show');
  chatEl.scrollTop = chatEl.scrollHeight;
});
document.querySelector('.agent-panel').appendChild(jumpBtn);

/* ---------------- 空态：还没开始聊时更窄，并给一句引导 ---------------- */

const panelEl = document.querySelector('.agent-panel');
const emptyEl = document.createElement('div');
emptyEl.className = 'chat-empty';
emptyEl.innerHTML =
  '<div class="chat-empty-ico" aria-hidden="true">✦</div>' +
  '<h3>薪事通 Agent</h3>' +
  '<p>把 offer 说清楚，剩下的交给它</p>' +
  '<ul class="empty-list">' +
    '<li>算清到手工资、社保公积金与累计个税</li>' +
    '<li>对比多个 offer，标出低基数、试用期打折等风险</li>' +
    '<li>一键生成可打印的薪酬报告</li>' +
  '</ul>';
chatEl.appendChild(emptyEl);

function setEmpty(on) {
  if (panelEl) panelEl.dataset.empty = on ? 'true' : 'false';
  emptyEl.style.display = on ? '' : 'none';
}
setEmpty(true);

/* ---------------- 结构渲染 ---------------- */

function appendUserTurn(text) {
  const root = document.createElement('div');
  root.className = 'turn user';
  root.innerHTML = '<div class="bubble"></div>';
  root.querySelector('.bubble').textContent = text;
  chatEl.appendChild(root);
  scrollDown(true);
  return root;
}

function createAiTurn() {
  const root = document.createElement('div');
  root.className = 'turn ai';
  root.innerHTML = '<div class="flow"></div>';
  const flow = root.querySelector('.flow');

  const waiting = document.createElement('div');
  waiting.className = 'waiting';
  waiting.innerHTML = '<i></i><i></i><i></i>';
  flow.appendChild(waiting);

  chatEl.appendChild(root);
  scrollDown(true);

  return { root, flow, waiting, think: null, answers: new Map(), lastAnswer: null, sawOutput: false };
}

function renderAsk(turn, data) {
  const box = document.createElement('div');
  box.className = 'ask-box';

  const q = document.createElement('p');
  q.className = 'ask-q';
  q.textContent = data.question || '还需要补充一点信息';
  box.appendChild(q);

  const list = document.createElement('div');
  list.className = 'ask-opts';

  function lock() {
    list.querySelectorAll('button').forEach(b => { b.disabled = true; });
  }

  (data.options || []).slice(0, 3).forEach(opt => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'ask-opt';
    b.textContent = opt;
    b.addEventListener('click', () => { lock(); sendMessage(opt); });
    list.appendChild(b);
  });

  const custom = document.createElement('button');
  custom.type = 'button';
  custom.className = 'ask-opt ask-opt-custom';
  custom.innerHTML = '<span class="ask-slash">/</span><span>自己补充</span>';
  custom.addEventListener('click', () => {
    lock();
    const input = document.getElementById('input');
    if (!input) return;
    input.value = '/ ';
    input.focus();
    input.setSelectionRange(2, 2);
  });
  list.appendChild(custom);

  box.appendChild(list);
  turn.flow.appendChild(box);
  scrollDown(true);
}

function dropWaiting(turn) {
  if (turn.waiting && turn.waiting.parentNode) turn.waiting.parentNode.removeChild(turn.waiting);
  turn.waiting = null;
}

function ensureThink(turn) {
  if (turn.think) return turn.think;
  const box = document.createElement('div');
  box.className = 'think';
  box.dataset.open = 'true';
  box.innerHTML =
    '<button class="think-head" type="button">' +
      '<span class="think-ico"></span>' +
      '<span class="think-title">思考中…</span>' +
      '<span class="think-time"></span>' +
      '<span class="chev">›</span>' +
    '</button>' +
    '<div class="think-body"><div class="think-text"></div></div>';
  box.querySelector('.think-head').addEventListener('click', () => {
    box.dataset.open = box.dataset.open === 'true' ? 'false' : 'true';
  });
  turn.flow.insertBefore(box, turn.flow.firstChild);
  turn.think = {
    box,
    textEl: box.querySelector('.think-text'),
    titleEl: box.querySelector('.think-title'),
    timeEl: box.querySelector('.think-time'),
    buf: '',
    startedAt: Date.now(),
    closed: false
  };
  scrollDown();
  return turn.think;
}

function closeThink(turn) {
  const t = turn.think;
  if (!t || t.closed) return;
  t.closed = true;
  const sec = Math.max(0.1, (Date.now() - t.startedAt) / 1000);
  t.titleEl.textContent = '已思考';
  t.timeEl.textContent = sec.toFixed(1) + ' 秒';
  t.box.dataset.state = 'done';
  t.box.dataset.open = 'false';
}

function addToolCard(turn, name, args) {
  dropWaiting(turn);
  closeThink(turn);

  const card = document.createElement('div');
  card.className = 'step';
  card.dataset.state = 'run';
  card.dataset.open = 'false';
  card.innerHTML =
    '<button class="step-head" type="button">' +
      '<span class="step-ico"></span>' +
      '<span class="step-label">' + esc(TOOL_LABEL[name] || name) + '</span>' +
      '<span class="step-sub">运行中</span>' +
      '<span class="chev">›</span>' +
    '</button>' +
    '<div class="step-body">' +
      '<div class="step-k">参数</div>' +
      '<pre class="step-pre" data-role="args"></pre>' +
      '<div class="step-k" data-role="res-k" hidden>结果</div>' +
      '<pre class="step-pre" data-role="res" hidden></pre>' +
    '</div>';
  card.querySelector('[data-role="args"]').textContent = JSON.stringify(args || {}, null, 2);
  card.querySelector('.step-head').addEventListener('click', () => {
    card.dataset.open = card.dataset.open === 'true' ? 'false' : 'true';
  });
  turn.flow.appendChild(card);
  scrollDown();
  return card;
}

function finishToolCard(card, result) {
  if (!card) return;
  const isErr = result && result.error;
  card.dataset.state = isErr ? 'error' : 'done';
  card.querySelector('.step-sub').textContent = isErr ? '失败' : '完成';
  const pre = card.querySelector('[data-role="res"]');
  pre.hidden = false;
  card.querySelector('[data-role="res-k"]').hidden = false;
  pre.textContent = JSON.stringify(result, null, 2);

  // 导出类工具返回 url：在卡片里给一个可直接点开的入口
  if (result && result.url && !isErr) {
    const isFeishu = /feishu|lark/i.test(result.url) || result.documentId;
    const link = document.createElement('a');
    link.className = 'step-link';
    link.href = api(result.url);
    link.target = '_blank';
    link.rel = 'noreferrer';
    link.textContent = isFeishu ? '打开飞书文档 ↗' : '打开报告 ↗';
    card.querySelector('.step-body').appendChild(link);
  }
  scrollDown();
}

function ensureAnswer(turn, round) {
  let a = turn.answers.get(round);
  if (a) return a;
  const box = document.createElement('div');
  box.className = 'answer';
  box.dataset.state = 'streaming';
  box.innerHTML = '<div class="md"></div><span class="caret"></span>';
  turn.flow.appendChild(box);
  a = { box, mdEl: box.querySelector('.md'), buf: '' };
  turn.answers.set(round, a);
  turn.lastAnswer = a;
  return a;
}

function appendAnswer(turn, round, text) {
  dropWaiting(turn);
  closeThink(turn);
  const a = ensureAnswer(turn, round);
  a.buf += text;
  a.mdEl.innerHTML = mdToHtml(a.buf);
  scrollDown();
}

function finishAnswer(turn, round, content) {
  const a = ensureAnswer(turn, round);
  if (content != null) a.buf = content;
  a.mdEl.innerHTML = mdToHtml(a.buf);
  a.box.dataset.state = 'done';
  scrollDown();
}

function addNotice(turn, text, kind) {
  const box = document.createElement('div');
  box.className = 'notice' + (kind ? ' ' + kind : '');
  box.textContent = text;
  turn.flow.appendChild(box);
  scrollDown();
  return box;
}

function addError(text) {
  dropWaiting(currentTurn || {});
  const box = document.createElement('div');
  box.className = 'msg err';
  box.textContent = '✕ ' + text;
  chatEl.appendChild(box);
  scrollDown(true);
}

let currentTurn = null;

/* ---------------- 发送 ---------------- */

const sendBtn = formEl.querySelector('button[type="submit"]');
const stopBtn = document.createElement('button');
stopBtn.className = 'stop-btn';
stopBtn.type = 'button';
stopBtn.textContent = '停止';
stopBtn.hidden = true;
(document.querySelector('.composer-tools') || formEl).appendChild(stopBtn);

/* Chat / Agent 模式：Agent 允许工具召回，Chat 只对话 */
const modePill = document.getElementById('modePill');
const MODE_KEY = 'xsT-agent-mode';
let agentMode = false;
try { agentMode = localStorage.getItem(MODE_KEY) === 'agent'; } catch (e) { agentMode = false; }

function applyMode() {
  if (!modePill) return;
  modePill.dataset.mode = agentMode ? 'agent' : 'chat';
  modePill.setAttribute('aria-pressed', agentMode ? 'true' : 'false');
  modePill.title = agentMode ? 'Agent：可调用计算与风险工具' : 'Chat：只对话，不调用工具';
  const nameEl = modePill.querySelector('.mode-name');
  if (nameEl) nameEl.textContent = agentMode ? 'Agent' : 'Chat';
  const icoEl = modePill.querySelector('.mode-ico');
  if (icoEl) icoEl.textContent = agentMode ? '🛠️' : '💬';
}
applyMode();

if (modePill) {
  modePill.addEventListener('click', () => {
    agentMode = !agentMode;
    try { localStorage.setItem(MODE_KEY, agentMode ? 'agent' : 'chat'); } catch (e) {}
    applyMode();
  });
}

let running = false;
let abortCtrl = null;

function setRunning(v) {
  running = v;
  if (sendBtn) sendBtn.hidden = v;
  stopBtn.hidden = !v;
}

stopBtn.addEventListener('click', () => {
  if (abortCtrl) abortCtrl.abort();
});

async function sendMessage(rawText) {
  const text = String(rawText || '').trim();
  if (!text || running) return;

  appendUserTurn(text);
  setEmpty(false);
  history.push({ role: 'user', content: text });

  const turn = createAiTurn();
  currentTurn = turn;
  abortCtrl = new AbortController();
  setRunning(true);

  let finalContent = null;
  let finished = false;

  try {
    const resp = await fetch(api('/api/chat'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ messages: history, mode: agentMode ? 'agent' : 'chat' }),
      signal: abortCtrl.signal
    });
    if (!resp.ok || !resp.body) throw new Error('HTTP ' + resp.status);

    const reader = resp.body.getReader();
    const decoder = new TextDecoder('utf-8');
    let buffer = '';
    let round = 0;
    let retryBox = null;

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

        if (data.r !== undefined) round = data.r;

        if (event === 'round') {
          closeThink(turn);
          turn.answers.forEach(a => { a.box.dataset.state = 'done'; });
        } else if (event === 'thinking') {
          const t = ensureThink(turn);
          t.buf += (data.t || '');
          t.textEl.textContent = t.buf;
          scrollDown();
        } else if (event === 'delta') {
          turn.sawOutput = true;
          appendAnswer(turn, round, data.t || '');
        } else if (event === 'ask') {
          turn.sawOutput = true;
          renderAsk(turn, data);
        } else if (event === 'tool_start') {
          turn.sawOutput = true;
          const card = addToolCard(turn, data.name, data.args);
          turn.pendingTool = card;
          if (window.__bridge && data.name && data.args) {
            try { window.__bridge.applyFromTool(data.name, data.args); } catch (e) {}
          }
        } else if (event === 'tool_end') {
          finishToolCard(turn.pendingTool, data.result);
          turn.pendingTool = null;
        } else if (event === 'retry') {
          const sec = Math.round((data.delayMs || 0) / 100) / 10;
          const txt = (data.model || '模型') + ' ' + (data.reason || '繁忙') + '，' + sec + 's 后第 ' + data.attempt + ' 次重试…';
          if (retryBox) retryBox.textContent = '⏳ ' + txt;
          else retryBox = addNotice(turn, '⏳ ' + txt, 'warn');
        } else if (event === 'queued') {
          if (data.position > 0) addNotice(turn, '⏳ ' + (data.message || '排队中…'), 'warn');
        } else if (event === 'final') {
          finalContent = data.content || '';
          finishAnswer(turn, data.r !== undefined ? data.r : round, finalContent);
        } else if (event === 'done') {
          finished = true;
          closeThink(turn);
        } else if (event === 'error') {
          addError(data.message || '未知错误');
          finished = true;
        }
      }
    }

    dropWaiting(turn);
    closeThink(turn);

    if (finalContent != null) {
      turn.answers.forEach(a => { a.box.dataset.state = 'done'; });
      history.push({ role: 'assistant', content: finalContent });
    } else if (!turn.sawOutput) {
      addNotice(turn, '（没有收到回答，请检查 API 配置或换个问法）', 'warn');
    } else if (!finished) {
      // 被停止或流中断
      turn.answers.forEach(a => { a.box.dataset.state = 'done'; });
      addNotice(turn, '已停止生成', 'warn');
    }
  } catch (err) {
    dropWaiting(turn);
    closeThink(turn);
    if (err && err.name === 'AbortError') addNotice(turn, '已停止生成', 'warn');
    else addError('请求失败：' + (err.message || err) + '（请检查 API 配置）');
  } finally {
    setRunning(false);
    abortCtrl = null;
  }
}

formEl.addEventListener('submit', (e) => {
  e.preventDefault();
  const text = inputEl.value.trim();
  if (!text) return;
  if (running) return; // 正在生成，先等这轮结束（或点停止）
  inputEl.value = '';
  sendMessage(text);
});

// 输入框自动长高
inputEl.addEventListener('input', () => {
  inputEl.style.height = 'auto';
  inputEl.style.height = Math.min(120, inputEl.scrollHeight) + 'px';
});

/* ---------------- 顶部 AI 入口 ---------------- */

const heroForm = document.getElementById('aiHeroForm');
const heroInput = document.getElementById('aiHeroInput');

function flashPanel() {
  const panel = document.querySelector('.agent-panel');
  if (!panel) return;
  panel.classList.remove('flash');
  void panel.offsetWidth;
  panel.classList.add('flash');
  setTimeout(() => panel.classList.remove('flash'), 1400);
}

if (heroForm && heroInput) {
  heroForm.addEventListener('submit', (e) => {
    e.preventDefault();
    const q = heroInput.value.trim();
    if (!q) { heroInput.focus(); return; }
    heroInput.value = '';
    flashPanel();
    sendMessage(q);
  });

  document.querySelectorAll('.ai-hero-chip').forEach(btn => {
    btn.addEventListener('click', () => {
      heroInput.value = btn.dataset.q || btn.textContent.trim();
      heroForm.requestSubmit();
    });
  });
}

})();
