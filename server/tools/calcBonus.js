'use strict';
const engine = require('../../vendor/xinsitong/engine.js');
const { resolveCityKey } = require('./cityMap.js');

const schema = {
  type: 'function',
  function: {
    name: 'calcBonus',
    description: '对比年终奖"单独计税"与"并入综合所得"两种方式的税额差异，并检测是否跨过 36000/144000/300000 等临界点。',
    parameters: {
      type: 'object',
      properties: {
        cityKey: { type: 'string' },
        grossMonthly: { type: 'number', description: '月薪（元）' },
        annualBonus: { type: 'number', description: '年终奖金额（元）' },
        specialDeductionMonthly: { type: 'number' },
        hfRate: { type: 'number' }
      },
      required: ['cityKey', 'grossMonthly', 'annualBonus']
    }
  }
};

function run(args) {
  const cityKey = resolveCityKey(args.cityKey);
  if (!cityKey) return { error: '城市未识别', received: args.cityKey };
  return engine.compareBonus({
    cityKey,
    grossMonthly: args.grossMonthly,
    annualBonus: args.annualBonus,
    specialDeductionMonthly: args.specialDeductionMonthly,
    hfRate: args.hfRate
  });
}

module.exports = { schema, run };
