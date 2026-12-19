'use strict';
/**
 * 变更段落 → 字段级 diff
 * 默认不调模型：只有显式传入 ask 才会抽取，避免管道在无人值守时消耗额度。
 */
const ITEMS = ['pension', 'medical', 'unemployment', 'injury', 'maternity'];

function buildPrompt(cityName, current, changedText) {
  const cur = {};
  for (const item of ITEMS) {
    if (current.bases && current.bases[item]) cur[item] = current.bases[item];
  }
  return [
    {
      role: 'system',
      content: [
        '你是政策参数抽取器。只输出 JSON，不要解释。',
        '任务：从通告原文里找出「缴费基数上下限」的新数值，与给定旧值对比。',
        '输出格式：{"effectiveFrom":"YYYY-MM-DD 或 null","bases":{"pension":{"min":数字或null,"max":数字或null}}}',
        '规则：只填原文明确写出的数字；原文没写就 null；禁止按 60%/300% 自行推算；无法判断返回 {}。'
      ].join('\n')
    },
    {
      role: 'user',
      content: `城市：${cityName}\n当前口径：${JSON.stringify(cur)}\n通告原文（节选）：\n${String(changedText || '').slice(0, 1600)}`
    }
  ];
}

function parseJson(text) {
  const s = String(text || '').trim();
  const m = s.match(/\{[\s\S]*\}/);
  if (!m) return null;
  try {
    const obj = JSON.parse(m[0]);
    return obj && obj.bases ? obj : null;
  } catch (e) {
    return null;
  }
}

/**
 * @param {object} o { cityName, current, changedText, ask? }
 * @returns {Promise<object|null>} 字段级 diff；任何异常返回 null（不阻塞主流程）
 */
async function extract(o) {
  const opt = o || {};
  if (!opt.ask) return null;
  if (!opt.changedText) return null;
  try {
    const out = await opt.ask(buildPrompt(opt.cityName, opt.current || {}, opt.changedText));
    return parseJson(out);
  } catch (e) {
    return null;
  }
}

module.exports = { buildPrompt, parseJson, extract };
