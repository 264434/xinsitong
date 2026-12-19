'use strict';

const prefs = require('../prefs.js');

const schema = {
  type: 'function',
  function: {
    name: 'rememberPref',
    description: '记住用户的长期偏好（默认缴费基数档位、公积金比例、回答风格、常用城市）。只在用户明确说「以后都这样」「默认按…」时调用，一次只记一项。',
    parameters: {
      type: 'object',
      properties: {
        socialBaseMode: { type: 'string', enum: ['min', 'actual', 'max'], description: '缴费基数档位：最低 / 实际 / 封顶' },
        housingFundRate: { type: 'number', description: '公积金比例，小数表示，如 0.05 = 5%' },
        style: { type: 'string', enum: ['concise', 'detailed'], description: '回答风格' },
        city: { type: 'string', description: '常用城市名，如 杭州' }
      }
    }
  }
};

const level = 'write-local';

function run(args) {
  const patch = {};
  for (const k of ['socialBaseMode', 'housingFundRate', 'style', 'city']) {
    if (args && args[k] !== undefined && args[k] !== null && args[k] !== '') patch[k] = args[k];
  }
  if (!Object.keys(patch).length) {
    return { error: '没有要记住的内容', code: 'BAD_PREF', param: 'args', expected: '至少一项', got: '{}', hint: '传 socialBaseMode / housingFundRate / style / city 之一' };
  }
  const r = prefs.save(patch);
  if (r.error) return Object.assign({ param: 'args', expected: '见可用偏好项', got: JSON.stringify(patch) }, r);
  return { ok: true, remembered: r.saved, hint: prefs.hint() };
}

module.exports = { schema, run, level };
