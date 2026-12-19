'use strict';
/**
 * 滚动摘要：上下文被按轮裁掉的那部分，压成一段短纪要挂到 system 动态段，
 * 让「早前定过的参数/排除的方案」不随裁剪丢失。
 *
 * 设计约束（都是为了让摘要永远不拖累主流程）：
 * - 被丢弃内容 < 200 token 就不调模型，纯截断即可
 * - 只调目标链最后一个（最便宜）的模型，非流式、3s 超时
 * - 任何异常/超时/解析失败一律返回空串，等价于退回纯截断
 */
const { chatOnce } = require('./llm.js');
const { estTokens, groupTurns } = require('./context.js');

const MIN_DROPPED_TOKENS = 200;
const MAX_MEMO_CHARS = 120;
// 摘要输入上限：被丢弃的部分可能很长，但真正要留住的是最早那批参数，
// 所以从头截断，既能提速也不丢关键信息
const MAX_INPUT_CHARS = 1600;

const SYSTEM_PROMPT = '你是对话压缩器。把用户与助手的旧对话压缩成 JSON。只输出 JSON，不要解释，不要代码块。';

const ROLE_TEXT = { user: '用户', assistant: '助手', tool: '工具' };

/**
 * 挑选摘要用的模型：摘要必须在 5s 内返回，否则等于没摘要。
 * 优先 SUMMARY_MODEL 指定；否则挑非推理型小模型（glm-4-flash 这类，
 * 带小数点的 4.5-flash/4.6 都是慢推理模型，实测 10s 以上）。
 */
function pickCheap(targets, preferred) {
  if (!targets || !targets.length) return null;
  if (preferred) {
    const hit = targets.find(t => String(t.model || '').includes(preferred));
    if (hit) return hit;
  }
  const small = targets.find(t => {
    const m = String(t.model || '');
    return /flash|mini|turbo|lite/i.test(m) && !/\d+\.\d+/.test(m);
  });
  return small || targets[targets.length - 1];
}

/** 把被丢弃的轮次拍平成纯文本（工具结果只留前 200 字，摘要不需要细节） */
function flatten(groups) {
  const text = groups
    .flat()
    .map(m => {
      const who = ROLE_TEXT[m.role] || m.role;
      let body = typeof m.content === 'string' ? m.content : JSON.stringify(m.content || '');
      if (body.length > 200) body = body.slice(0, 200) + '…';
      return `${who}：${body}`;
    })
    .join('\n');
  return text.length > MAX_INPUT_CHARS ? text.slice(0, MAX_INPUT_CHARS) + '…' : text;
}

/**
 * 从模型输出里抠出 JSON。
 * 实测 glm-4-flash 会输出全角引号、全角逗号，甚至漏掉冒号（“open”[]），
 * 所以三级降级：直接解析 → 修理标点后再解析 → 按 key 抓数组。
 */
function parseJson(text) {
  const s = String(text || '').trim().replace(/^```(?:json)?/i, '').replace(/```$/, '').trim();
  const i = s.indexOf('{');
  const j = s.lastIndexOf('}');
  if (i < 0 || j <= i) return null;
  const body = s.slice(i, j + 1);

  try {
    return JSON.parse(body);
  } catch (e) { /* 继续尝试修理 */ }

  const repaired = body
    .replace(/[“”]/g, '"')
    .replace(/[‘’]/g, "'")
    .replace(/：/g, ':')
    .replace(/，/g, ',');
  try {
    return JSON.parse(repaired);
  } catch (e) { /* 再退一步：不要求是合法 JSON */ }

  return lenientParse(repaired);
}

/** 按 key 抓 [ ... ] 里的字符串，容忍漏冒号/多余引号 */
function lenientParse(body) {
  const out = {};
  let hit = false;
  for (const key of ['confirmed', 'rejected', 'open']) {
    const m = new RegExp('"?' + key + '"?\\s*:?\\s*\\[([^\\]]*)\\]').exec(body);
    if (!m) continue;
    out[key] = m[1]
      .split(',')
      .map(x => x.replace(/^[\s"']+|[\s"']+$/g, '').trim())
      .filter(Boolean);
    hit = true;
  }
  return hit ? out : null;
}

/** 有些小模型会把数组元素写成对象，这里统一压成短句 */
function itemText(x) {
  if (x && typeof x === 'object') {
    return Object.values(x).map(v => String(v == null ? '' : v).trim()).filter(Boolean).join(' ');
  }
  return String(x == null ? '' : x).trim();
}

/** 把三个字段渲染成给模型看的纪要；全空就是空串 */
function renderMemo(obj) {
  const parts = [
    ['已确认', obj.confirmed],
    ['已排除', obj.rejected],
    ['待确认', obj.open]
  ]
    .map(([label, arr]) => {
      const list = (Array.isArray(arr) ? arr : [])
        .map(itemText)
        .filter(Boolean)
        .slice(0, 5);
      return list.length ? `${label}：${list.join('；')}` : '';
    })
    .filter(Boolean);

  const text = parts.join('\n');
  if (!text) return '';
  // 抬头直接写明「这是有效事实」，否则模型容易当成背景资料而重复追问
  return `【更早对话纪要（旧对话已被裁剪，以下内容真实有效，回答时直接采用，不要重复追问）】\n${text.slice(0, MAX_MEMO_CHARS * 3)}`;
}

/**
 * @param {Array} messages 完整用户历史（含将被裁掉的前段）
 * @param {object} opts { keepTurns, targets, timeoutMs, minTokens }
 * @returns {Promise<{memo:string, tokens:number, ms:number, skipped:boolean, error?:string}>}
 */
async function summarizeDropped(messages, opts = {}) {
  const {
    keepTurns = 4,
    targets = [],
    model,
    timeoutMs = 5000,
    minTokens = MIN_DROPPED_TOKENS,
    onDrop
  } = opts;

  const empty = { memo: '', tokens: 0, ms: 0, skipped: true };

  const groups = groupTurns(messages);
  // 与 context.assemble 的裁剪口径保持一致：至少保留最后一轮
  const cut = groups.length - Math.max(1, keepTurns);
  if (cut <= 0) return empty;

  const text = flatten(groups.slice(0, cut));
  const size = estTokens(text);
  if (size < minTokens) return empty;

  const target = pickCheap(targets, model);
  if (!target) return empty;

  // 摘要前先让调用方存档：压掉的原文必须留得住，否则查不了「当时到底说了什么」
  if (onDrop) {
    try { onDrop({ dropped: text, tokens: size, droppedTurns: cut, totalTurns: groups.length }); }
    catch (e) { /* 存档失败不影响摘要 */ }
  }

  const startedAt = Date.now();
  try {
    const msg = await chatOnce(
      target,
      [
        { role: 'system', content: SYSTEM_PROMPT },
        {
          role: 'user',
          content: `旧对话：\n${text}\n\n输出 JSON，格式：{"confirmed":["已确定的结论或参数"],"rejected":["已排除的选项"],"open":["尚未解决的问题"]}\n每项不超过 20 字，总字数不超过 ${MAX_MEMO_CHARS}，没有内容就给空数组。`
        }
      ],
      [],
      timeoutMs
    );
    const reply = String((msg && msg.content) || '');
    const obj = parseJson(reply);
    return {
      memo: obj ? renderMemo(obj) : '',
      tokens: size + estTokens(reply),
      ms: Date.now() - startedAt,
      skipped: false
    };
  } catch (e) {
    // 摘要失败绝不影响主流程：降级成纯截断
    return {
      memo: '',
      tokens: size,
      ms: Date.now() - startedAt,
      skipped: false,
      error: String((e && e.message) || e)
    };
  }
}

module.exports = { summarizeDropped, pickCheap, MIN_DROPPED_TOKENS, parseJson, renderMemo };
