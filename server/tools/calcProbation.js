'use strict';
const engine = require('../../vendor/xinsitong/engine.js');
const { resolveCityKey } = require('./cityMap.js');

const schema = {
  type: 'function',
  function: {
    name: 'calcProbation',
    description: '对比试用期 vs 转正的薪资差额，并校验试用期工资是否低于 80%、是否低于最低工资、试用期长度是否合规。',
    parameters: {
      type: 'object',
      properties: {
        cityKey: { type: 'string' },
        grossMonthly: { type: 'number', description: '转正月薪（元）' },
        probationMonths: { type: 'number', description: '试用期月数（1-6）' },
        probationRate: { type: 'number', description: '试用期工资比例，如 0.8 表示八折' },
        contractYears: { type: 'number', description: '合同期限（年），如 1/2/3/5' }
      },
      required: ['cityKey', 'grossMonthly', 'probationMonths', 'probationRate', 'contractYears']
    }
  }
};

function run(args) {
  const cityKey = resolveCityKey(args.cityKey);
  if (!cityKey) return { error: '城市未识别', received: args.cityKey };
  return engine.compareProbation({
    cityKey,
    grossMonthly: args.grossMonthly,
    probationMonths: args.probationMonths,
    probationRate: args.probationRate,
    contractYears: args.contractYears
  });
}

module.exports = { schema, run };
