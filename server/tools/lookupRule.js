'use strict';
const idx = require('../rag/rulesIndex.js');

const schema = {
  type: 'function',
  function: {
    name: 'lookupRule',
    description: '查询政策法规原文。可按 ruleId 精确查（如 social-insurance-law-60），也可按关键词模糊查（如"试用期""年终奖""加班费"）。引用任何法条前必须先调用本工具获取原文，不得凭记忆撰写。',
    parameters: {
      type: 'object',
      properties: {
        ruleId: { type: 'string', description: '（与 keyword 二选一）精确 ruleId，如 social-insurance-law-60' },
        keyword: { type: 'string', description: '（与 ruleId 二选一）自然语言关键词，如"试用期""年终奖""离职补偿"' }
      }
    }
  }
};

function run(args) {
  if (args.ruleId) {
    const r = idx.getRule(args.ruleId);
    if (!r) return { error: 'ruleId 未找到: ' + args.ruleId };
    return { hits: [{ ruleId: args.ruleId, ...r }] };
  }
  if (args.keyword) {
    const ids = idx.searchByKeyword(args.keyword);
    if (!ids.length) return { hits: [], note: '未命中关键词，可换一个词再试' };
    return {
      hits: ids.map(id => ({ ruleId: id, ...idx.getRule(id) }))
    };
  }
  return { error: '必须提供 ruleId 或 keyword 之一' };
}

module.exports = { schema, run };
