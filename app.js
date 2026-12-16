'use strict';

const chatEl = document.getElementById('chat');
const inputEl = document.getElementById('input');
const formEl = document.getElementById('composer');
const baseEl = document.getElementById('baseURL');
const keyEl = document.getElementById('apiKey');
const modelEl = document.getElementById('model');
const saveBtn = document.getElementById('saveCfg');

// 历史消息（不包含 system，由后端补）
const history = [];

// 载入已保存配置
fetch('/api/config').then(r => r.json()).then(cfg => {
  baseEl.value = cfg.baseURL || '';
  modelEl.value = cfg.model || '';
  if (cfg.hasKey) keyEl.placeholder = '（已保存，留空则不变）';
}).catch(() => {});

saveBtn.addEventListener('click', async () => {
  const body = { baseURL: baseEl.value, model: modelEl.value };
  if (keyEl.value) body.apiKey = keyEl.value;
  const r = await fetch('/api/config', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body)
  }).then(r => r.json());
  saveBtn.textContent = r.ok ? '已保存 ✓' : '保存失败';
  setTimeout(() => saveBtn.textContent = '保存配置', 1500);
});

function appendMsg(role, text, extraClass) {
  const div = document.createElement('div');
  div.className = 'msg ' + role + (extraClass ? ' ' + extraClass : '');
  div.textContent = text;
  chatEl.appendChild(div);
  window.scrollTo({ top: document.body.scrollHeight, behavior: 'smooth' });
  return div;
}

/** 会话标识：刷新页面后仍能续跑没跑完的那一轮 */
let threadId = sessionStorage.getItem('xs_thread') || '';

formEl.addEventListener('submit', async (e) => {
  e.preventDefault();
  const text = inputEl.value.trim();
  if (!text) return;
  inputEl.value = '';

  appendMsg('user', text);
  history.push({ role: 'user', content: text });

  // 占位的 assistant 消息，后续逐字填
  const asst = appendMsg('assistant', '');
  asst.textContent = '（思考中…）';

  await runChat({ messages: history }, asst);
});

/**
 * 走一次 SSE；payload 决定这是新问题还是断点续跑
 */
async function runChat(payload, asst) {
  let finalBuf = '';
  let gotError = false;

  try {
    const resp = await fetch('/api/chat', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });

    if (!resp.ok || !resp.body) {
      throw new Error('HTTP ' + resp.status);
    }

    const reader = resp.body.getReader();
    const decoder = new TextDecoder('utf-8');
    let buffer = '';

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });

      // 按 SSE 事件切分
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
        try { data = JSON.parse(dataLines.join('\n')); }
        catch (_) { continue; }

        if (event === 'meta') {
          // 记住会话标识：断流后前端才知道要续哪一条
          threadId = data.threadId || threadId;
          if (threadId) sessionStorage.setItem('xs_thread', threadId);
        } else if (event === 'tool_start') {
          appendMsg('tool', '→ 调用 ' + data.name + '  ' + JSON.stringify(data.args));
        } else if (event === 'tool_end') {
          const summary = JSON.stringify(data.result).slice(0, 200);
          appendMsg('tool', '← ' + data.name + ' 返回: ' + summary);
        } else if (event === 'verify') {
          if (data.ok) {
            appendMsg('tool', '✔ 数字核对通过：' + data.checked + ' 处金额与计算结果一致');
          } else {
            const list = (data.mismatches || []).map(m => m.raw).join('、');
            appendMsg('tool', (data.action === 'retry' ? '⚠ 数字核对不通过，正在按计算结果重写：' : '⚠ 数字核对仍有偏差，请以计算结果为准：') + list);
          }
        } else if (event === 'final') {
          finalBuf += data.content || '';
          asst.textContent = finalBuf || '（无返回）';
        } else if (event === 'error') {
          gotError = true;
          appendMsg('error', '❌ ' + (data.message || '未知错误'));
          asst.textContent = '';
          // 只有「还能续跑」的故障才给继续按钮（如鉴权失败就该去改配置）
          if (data.retryable !== false) offerResume(asst);
        } else if (event === 'done') {
          // 结束
        }
      }
    }

    if (finalBuf) history.push({ role: 'assistant', content: finalBuf });
    else if (!gotError && (!asst.textContent || asst.textContent === '（思考中…）')) {
      asst.textContent = '（未收到回答）';
    }
  } catch (err) {
    asst.textContent = '';
    appendMsg('error', '❌ 请求失败：' + err.message + '（请先检查 API 配置）');
    offerResume(asst);
  }
}

/** 断点续跑入口：有会话标识时才出现，点了从上次中断处继续 */
function offerResume(asst) {
  if (!threadId) return;
  const div = document.createElement('div');
  div.className = 'msg tool';
  div.textContent = '这轮没跑完： ';
  const btn = document.createElement('button');
  btn.textContent = '继续上次回答';
  btn.style.cssText = 'padding:2px 10px;cursor:pointer';
  btn.addEventListener('click', () => {
    div.remove();
    asst.textContent = '（继续中…）';
    runChat({ threadId: threadId, resume: true, messages: [] }, asst);
  });
  div.appendChild(btn);
  chatEl.appendChild(div);
}
