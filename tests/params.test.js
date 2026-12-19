/**
 * 城市参数知识库（RAG）单测：检索命中、别名、误命中、参数卡内容、lookupParams 工具
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert');

const idx = require('../server/rag/paramsIndex.js');
const lookupParams = require('../server/tools/lookupParams.js');
const engine = require('../vendor/xinsitong/engine.js');
const cityStore = require('../server/rag/cityStore.js');

test('深圳 + 社保最低基数：命中 shenzhen，数字与 engine 一致', () => {
  const hit = idx.searchParams('深圳22K按最低基数缴社保，到手多少？');
  assert.ok(hit, '应命中');
  assert.strictEqual(hit.cityKey, 'shenzhen');
  assert.strictEqual(hit.doc.socialMinBase, engine.CITIES.shenzhen.minBase);
  assert.strictEqual(hit.doc.socialMinBase, 5521);
});

test('公积金下限也能命中，且与真源一致', () => {
  const hit = idx.searchParams('杭州公积金基数下限是多少');
  assert.ok(hit);
  assert.strictEqual(hit.cityKey, 'hangzhou');
  assert.strictEqual(hit.doc.hfMinBase, cityStore.currentAt('hangzhou').bases.housingFund.min);
});

test('没有参数意图词：不注入（避免无关对话被塞知识）', () => {
  assert.strictEqual(idx.searchParams('深圳有什么好吃的'), null);
  assert.strictEqual(idx.searchParams('帮我写一段自我介绍'), null);
});

test('有意图词但没有城市：不命中（城市不同答案不同，该问用户）', () => {
  assert.strictEqual(idx.searchParams('社保最低基数是多少'), null);
});

test('单字别名不误伤普通词', () => {
  assert.strictEqual(idx.findCity('深度思考'), null);
  assert.strictEqual(idx.findCity('深圳'), 'shenzhen');
  assert.strictEqual(idx.findCity('sz'), 'shenzhen');
});

test('参数卡含关键数字与「无需再问」提示', () => {
  const card = idx.cardText('shenzhen');
  assert.ok(card.includes('深圳'));
  assert.ok(card.includes('5521'));
  assert.ok(card.includes('公积金'));
  assert.ok(card.includes('无需再问用户'));
  assert.ok(card.length < 400, '参数卡要短，别把上下文撑爆');
});

test('lookupParams 工具：能按城市名查到同一张卡', () => {
  const r = lookupParams.run({ city: '深圳' });
  assert.strictEqual(r.city, 'shenzhen');
  assert.strictEqual(r.card, idx.cardText('shenzhen'));
  assert.strictEqual(r.doc.socialMinBase, 5521);
});

test('lookupParams 工具：未知城市返回明确错误', () => {
  const r = lookupParams.run({ city: '火星' });
  assert.ok(r.error);
});

test('所有城市都能生成参数卡（不漏字段）', () => {
  const docs = idx.buildDocs();
  assert.ok(Object.keys(docs).length >= cityStore.listKeys().length);
  for (const key of Object.keys(docs)) {
    const card = idx.cardText(key);
    assert.ok(card.includes('社保基数'), key + ' 缺少社保基数');
    assert.ok(card.includes('公积金基数'), key + ' 缺少公积金基数');
  }
});

test('扩城后的城市用简称也能检索（不依赖 engine 副作用）', () => {
  assert.strictEqual(idx.findCity('洛阳'), 'cn410300');
  assert.strictEqual(idx.findCity('洛阳月薪12K社保最低基数').slice(0, 2), 'cn');
  assert.strictEqual(idx.findCity('甘孜藏族自治州'), 'cn513300');
  assert.strictEqual(idx.findCity('甘孜社保基数'), 'cn513300');
  assert.strictEqual(idx.findCity('湘西公积金'), 'cn433100');
});

test('派生城市参数卡带「派生/待核」提示', () => {
  const card = idx.cardText('cn410300');
  assert.ok(/派生|待核/.test(card), '洛阳费率来自省模板，卡片必须提示');
});
