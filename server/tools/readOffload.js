'use strict';
/**
 * 回读被卸载的大输出（分片）
 * 只接受本系统生成的 id，不接受路径，避免模型拿路径去读别的文件。
 */
const offload = require('../offload.js');

const schema = {
  type: 'function',
  function: {
    name: 'readOffload',
    description: '当工具结果被卸载（返回里有 offloaded:true 与 id）时，用本工具按需分片回读完整内容。不要用它读无关内容。',
    parameters: {
      type: 'object',
      properties: {
        id: { type: 'string', description: '卸载标识，形如 of_xxxxxxxxxxxx' },
        offset: { type: 'number', description: '起始字符位置，默认 0' },
        limit: { type: 'number', description: '本次最多返回多少字符，默认 4000，上限 20000' }
      },
      required: ['id']
    }
  }
};

function run(args) {
  const a = args || {};
  return offload.get(a.id, a.offset, a.limit);
}

module.exports = { schema, run };
