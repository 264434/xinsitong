'use strict';
const engine = require('../../vendor/xinsitong/engine.js');
const { resolveCityKey } = require('./cityMap.js');

const schema = {
  type: 'function',
  function: {
    name: 'calcSeverance',
    description: '计算离职经济补偿。type: N=协商解除 / N+1=无过失性辞退 / 2N=违法解除。月工资高于当地社平 3 倍时自动封顶。',
    parameters: {
      type: 'object',
      properties: {
        cityKey: { type: 'string' },
        monthlyWage: { type: 'number', description: '离职前 12 个月平均月薪' },
        years: { type: 'number', description: '工作年限（年，支持 0.5）' },
        type: { type: 'string', enum: ['N', 'N+1', '2N'] }
      },
      required: ['cityKey', 'monthlyWage', 'years', 'type']
    }
  }
};

function run(args) {
  const cityKey = resolveCityKey(args.cityKey);
  if (!cityKey) return { error: '城市未识别', received: args.cityKey };
  return engine.calcSeverance({
    cityKey,
    monthlyWage: args.monthlyWage,
    years: args.years,
    type: args.type || 'N'
  });
}

module.exports = { schema, run };
