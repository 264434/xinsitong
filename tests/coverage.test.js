/**
 * 城市覆盖率与省级回退：未收录城市给出省级可参考口径而不是直接拒绝
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert');
const coverage = require('../server/rag/coverage.js');

test('registry 覆盖全国地级市，六批扩城后 337 城全部收录', () => {
  const s = coverage.summary();
  assert.ok(s.total > 300 && s.total < 400, '地级市数量应在 300-400 之间，实际 ' + s.total);
  assert.strictEqual(s.covered, s.total);
  assert.strictEqual(s.missing, 0);
});

test('已收录城市返回 official，并带完整参数状态', () => {
  const sz = coverage.lookup('深圳');
  assert.strictEqual(sz.status, 'official');
  assert.strictEqual(sz.cityKey, 'shenzhen');
  assert.strictEqual(coverage.lookup('上海').status, 'official');
  assert.strictEqual(coverage.lookup('西安市').status, 'official', '带「市」后缀也要能匹配');
  assert.strictEqual(coverage.lookup('江门').status, 'official', '第一批扩城城市也算已收录');
});

test('省级口径齐全：27 省都有上下限与可追溯链接', () => {
  const doc = coverage.provincePolicy();
  assert.ok(doc.provinces.length >= 27, '应覆盖 27 个省级口径，实际 ' + doc.provinces.length);
  for (const p of doc.provinces) {
    assert.ok(p.min > 0 && p.max > p.min, p.name + ' 区间不合法');
    assert.ok(/^https?:\/\//.test(String(p.url || '')), p.name + ' 缺少来源链接');
  }
});

test('扩城后的自治州/地区也能被识别为 official', () => {
  for (const name of ['拉萨', '阿坝', '湘西', '延边', '昌吉', '黔东南']) {
    const hit = coverage.lookup(name);
    assert.ok(hit, name + ' 应能在清单里找到');
    assert.strictEqual(hit.status, 'official', name + ' 应已收录');
  }
});

test('采集队列：全覆盖后为空，不再有待采城市', () => {
  const q = coverage.collectionQueue();
  assert.strictEqual(q.length, 0);
  assert.strictEqual(q.reduce((a, g) => a + g.count, 0), coverage.summary().missing);
});

test('查不到的城市返回 null，不抛错', () => {
  assert.strictEqual(coverage.lookup('火星'), null);
  assert.strictEqual(coverage.lookup(''), null);
});

test('从自然语言里识别城市并命中 official 参数卡', () => {
  const hit = coverage.findCityInText('阿坝月薪一万，社保按最低基数缴，到手多少？');
  assert.ok(hit, '应识别出阿坝');
  assert.strictEqual(hit.status, 'official');
  const card = require('../server/rag/paramsIndex.js').cardText(hit.cityKey);
  assert.ok(card.includes('社保基数'), card);
  assert.ok(card.includes('公积金基数'), card);
  assert.ok(card.includes('派生') || card.includes('待核'), '阿坝公积金是派生的，卡片必须提示');
});

test('已收录城市不会被误判为 partial', () => {
  const hit = coverage.findCityInText('深圳 22K 按最低基数');
  assert.strictEqual(hit.status, 'official');
  const jm = coverage.findCityInText('江门月薪一万');
  assert.strictEqual(jm.status, 'official');
});
