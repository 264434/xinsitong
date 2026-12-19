'use strict';
const idx = require('../rag/paramsIndex.js');

const schema = {
  type: 'function',
  function: {
    name: 'lookupParams',
    description: '查询城市的政策参数：社保缴费基数上下限、各险种（医疗/失业/工伤/生育）单独区间、公积金基数与默认比例、最低工资、社平工资。用户在问题里提到「按最低基数缴」「社保基数是多少」「公积金下限」时必须先查这里，不要反问用户具体数字。',
    parameters: {
      type: 'object',
      properties: {
        city: { type: 'string', description: '城市名或 key，如「深圳」/shenzhen' }
      },
      required: ['city']
    }
  }
};

function run(args) {
  const cityKey = idx.findCity(args.city || '');
  if (!cityKey) {
    return { error: '未识别的城市：' + (args.city || ''), note: '请用支持的城市名，如 深圳 / 杭州' };
  }
  return { city: cityKey, card: idx.cardText(cityKey), doc: idx.buildDocs()[cityKey] };
}

module.exports = { schema, run };
