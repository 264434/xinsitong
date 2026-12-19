'use strict';
const engine = require('../../vendor/xinsitong/engine.js');
const { resolveCityKey } = require('./cityMap.js');

const schema = {
  type: 'function',
  function: {
    name: 'calcSalary',
    description: '计算一个城市一个月薪的到手工资、五险一金明细、全年累计个税、风险点。用于用户描述一个 offer 月薪时调用。用户说「按最低基数缴社保」时传 socialBaseMode:"min"，不要询问基数具体是多少。',
    parameters: {
      type: 'object',
      properties: {
        cityKey: { type: 'string', description: '城市 key，必须从以下列表选一个：' },
        grossMonthly: { type: 'number', description: '月薪（元）' },
        socialBaseMode: {
          type: 'string',
          enum: ['min', 'max', 'actual'],
          description: '（可选）缴费基数口径：用户说「按最低基数」传 min（自动取该城市下限），说「按上限/封顶」传 max，说「按实际工资」或不提则传 actual。'
        },
        socialBase: { type: 'number', description: '（可选）仅当用户给出明确数字时才传，如「按 8000 缴」。与 socialBaseMode 同时出现时以本字段为准。' },
        hfRate: { type: 'number', description: '（可选）公积金比例，如 0.05 / 0.07 / 0.12，未提供则用城市默认值。' },
        specialDeductionMonthly: { type: 'number', description: '（可选）每月专项附加扣除（租房/赡养老人等），默认 0。' }
      },
      required: ['cityKey', 'grossMonthly']
    }
  }
};

function run(args) {
  // 幂等：确保 engine 已同步到真源（独立调用/测试时也成立）
  require('../rag/engineSync.js').apply();
  const cityKey = resolveCityKey(args.cityKey);
  if (!cityKey) {
    return { error: '城市未识别，请从支持的城市列表中选择。', received: args.cityKey };
  }
  const city = engine.CITIES[cityKey];
  // 最低/最高基数口径由工具自己解析：让模型抄数字容易抄错，也让「按最低基数」真的按最低算
  let socialBase = args.socialBase;
  const mode = args.socialBaseMode;
  if ((socialBase == null || socialBase === '') && mode === 'min') socialBase = city.minBase;
  if ((socialBase == null || socialBase === '') && mode === 'max') socialBase = city.maxBase;

  const input = {
    cityKey,
    grossMonthly: args.grossMonthly,
    socialBase: socialBase != null && socialBase !== '' ? socialBase : undefined,
    hfRate: args.hfRate,
    specialDeductionMonthly: args.specialDeductionMonthly
  };
  const r = engine.compute(input);
  // 精简输出：只保留 LLM 解释需要的字段，避免 token 爆炸
  return {
    paramVersion: r.paramVersion,
    city: r.city.name,
    baseMode: mode || (socialBase != null ? 'manual' : 'actual'),
    baseUsed: r.input && r.input.base,
    personal: r.personal,
    employer: r.employer,
    personalTotal: r.personalTotal,
    employerTotal: r.employerTotal,
    summary: r.summary,
    risks: r.risks
  };
}

module.exports = { schema, run };
