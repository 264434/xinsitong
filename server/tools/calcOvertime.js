'use strict';
const engine = require('../../vendor/xinsitong/engine.js');

const schema = {
  type: 'function',
  function: {
    name: 'calcOvertime',
    description: '计算加班费。小时工资 = 月薪 ÷ 21.75 ÷ 8；工作日 1.5 倍、休息日 2 倍、法定节假日 3 倍。',
    parameters: {
      type: 'object',
      properties: {
        monthlyWage: { type: 'number' },
        weekdayHours: { type: 'number', description: '每月工作日加班小时数' },
        restDayHours: { type: 'number', description: '每月休息日加班小时数' },
        holidayHours: { type: 'number', description: '每月法定节假日加班小时数' }
      },
      required: ['monthlyWage']
    }
  }
};

function run(args) {
  return engine.calcOvertime({
    monthlyWage: args.monthlyWage,
    weekdayHours: args.weekdayHours || 0,
    restDayHours: args.restDayHours || 0,
    holidayHours: args.holidayHours || 0
  });
}

module.exports = { schema, run };
