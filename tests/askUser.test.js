/**
 * askUser 兜底解析：模型把选项写进正文时，反推出可点选项
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert');
const askUser = require('../server/tools/askUser.js');

test('正文里的 1./2./3. 选择题能反推出可点选项', () => {
  const text = [
    '我需要确认一下您的裁员类型，因为不同类型的补偿标准不同：',
    '',
    '1. N - 协商解除（双方协商一致解除劳动合同）',
    '2. N+1 - 无过失性辞退（公司因客观情况变化裁员）',
    '3. 2N - 违法解除（公司违法裁员）',
    '',
    '请告诉我您属于哪种情况，这样我可以为您准确计算经济补偿金。'
  ].join('\n');
  const r = askUser.fromText(text);
  assert.ok(r, '应识别为选择题');
  assert.deepStrictEqual(r.options, ['N - 协商解除', 'N+1 - 无过失性辞退', '2N - 违法解除']);
  assert.match(r.question, /裁员类型/);
});

test('中文序号 / 括号序号 / 项目符合同样识别', () => {
  const r = askUser.fromText('你的月薪按哪种口径算？\n\n① 税前 22K\n② 税前 18K\n请问您是哪一种');
  assert.ok(r);
  assert.deepStrictEqual(r.options, ['税前 22K', '税前 18K']);
});

test('普通编号列表不误判为选择题', () => {
  const text = [
    '首月到手 14,046.55 元，关键数字如下：',
    '1. 首月实发 14,046.55',
    '2. 全年平均到手 13,603.71',
    '3. 全年个税 2,180.00',
    '以上结果仅供参考，不构成法律或税务意见。'
  ].join('\n');
  assert.strictEqual(askUser.fromText(text), null);
});

test('正文在列多个待问事项（选项本身是问句）时不硬转', () => {
  const text = [
    '我需要了解一些额外信息：',
    '1. 您在公司工作了多长时间？',
    '2. 裁员类型是哪种？',
    '请告诉我您的具体工作年限和裁员类型。'
  ].join('\n');
  assert.strictEqual(askUser.fromText(text), null);
});

test('只有一个选项或超长正文不处理', () => {
  assert.strictEqual(askUser.fromText('请选择：\n1. 昆明\n请问您选哪个'), null);
  assert.strictEqual(askUser.fromText('x'.repeat(900) + '\n1. a\n2. b\n请告诉我'), null);
});

test('工具本身仍按 schema 返回 asked/question/options', () => {
  const r = askUser.run({ question: '城市是？', options: ['a', 'b', 'c', 'd'] });
  assert.strictEqual(r.asked, true);
  assert.strictEqual(r.options.length, 3);
});
