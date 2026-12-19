'use strict';

const schema = {
  type: 'function',
  function: {
    name: 'askUser',
    description: '需要用户补充信息或在几个选项里做选择时调用（缺城市/月薪、裁员类型 N 或 N+1 或 2N、试用期折扣、专项附加扣除等）。用户给的金额或年限是负数、0 或明显不合常理时，必须先问清原值，禁止自行改成正数或别的数再算。界面会把 options 渲染成可点击按钮，所以不要在正文里手写「1. 2. 3.」让用户打字。一次给出最多 3 个最可能的候选值，每项能直接当作下一轮用户回答。不要自己假设关键参数后直接计算。',
    parameters: {
      type: 'object',
      properties: {
        question: { type: 'string', description: '一句话说明缺什么，如「月薪大概是多少？」' },
        options: {
          type: 'array',
          description: '3 个候选值，按可能性从高到低，每项不超过 14 字，且可直接当作下一轮用户回答',
          items: { type: 'string' }
        }
      },
      required: ['question', 'options']
    }
  }
};

function run(args) {
  return {
    asked: true,
    question: args.question || '还需要补充一点信息',
    options: Array.isArray(args.options) ? args.options.slice(0, 3) : []
  };
}

// 兜底：模型偶尔不调 askUser，而是在正文里手写「1. … 2. … 3. …」让用户打字。
// 这种文本反推出可点选项，界面不至于只剩一段没法点的文字。
const ASK_TAIL = /(请告诉我|请选择|请选一个|请确认|请问您|您属于|麻烦告诉|告诉我您|需要确认|选哪一|哪一个|哪种情况)/;
const OPT_LINE = /^\s*(?:(\d{1,2})[.、)．]|[（(](\d{1,2})[）)]|([①②③④⑤]))\s*(.+?)\s*$/;

function cleanLabel(raw) {
  const s = String(raw)
    .replace(/[（(][^）)]*[）)]/g, '')
    .replace(/^[-—\s:：]+|[-—\s:：]+$/g, '')
    .trim();
  return s.slice(0, 14);
}

/**
 * @param {string} text 模型最终正文
 * @returns {{question:string, options:string[]}|null} 命中「正文里的选择题」才返回
 */
function fromText(text) {
  const src = String(text || '');
  if (!src || src.length > 800) return null;
  const lines = src.split(/\r?\n/);

  const options = [];
  let firstOpt = -1;
  for (let i = 0; i < lines.length; i++) {
    const m = OPT_LINE.exec(lines[i]);
    if (!m) continue;
    if (firstOpt < 0) firstOpt = i;
    const label = cleanLabel(m[4]);
    // 选项本身是个问题（「工龄多久？」）说明正文是在列多个待问事项，不是选择题，别硬转
    if (label && /[？?]$/.test(label)) continue;
    if (label) options.push(label);
  }
  if (options.length < 2) return null;

  // 只认「末尾在催用户做选择」的文本，避免把普通编号列表误判成选择题
  const tail = lines.filter(l => l.trim()).slice(-2).join(' ');
  if (!ASK_TAIL.test(tail)) return null;

  let prev = '';
  for (let i = firstOpt - 1; i >= 0; i--) {
    if (lines[i].trim()) { prev = lines[i].trim().replace(/[：:]\s*$/, ''); break; }
  }
  return {
    question: (prev || '请选择最符合您情况的一项').slice(0, 80),
    options: options.slice(0, 3)
  };
}

module.exports = { schema, run, fromText };
