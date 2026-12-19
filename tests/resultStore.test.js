'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

// 用临时目录隔离，绝不触碰真实业务记录
const TMP = path.join(os.tmpdir(), 'kb-results-test-' + process.pid);
process.env.RESULT_STORE_DIR = TMP;
const store = require('../server/rag/resultStore.js');

test.before(() => {
  fs.rmSync(TMP, { recursive: true, force: true });
  fs.mkdirSync(TMP, { recursive: true });
});

test.after(() => {
  fs.rmSync(TMP, { recursive: true, force: true });
});

test('append 落库并可按城市检索', () => {
  store.append({ question: '昆明12K', cityKey: 'cn530100', cityName: '昆明市', grossMonthly: 12000, socialBaseMode: 'min', hfRate: 0.05, firstMonthNet: 11136.55, avgNet: 10903.71, baseUsed: 4403 });
  store.append({ question: '南宁10K', cityKey: 'cn450100', cityName: '南宁市', grossMonthly: 10000, socialBaseMode: 'min', firstMonthNet: 9421.5, avgNet: 9300.2 });
  const hits = store.byCity('cn530100');
  assert.strictEqual(hits.length, 1);
  assert.strictEqual(hits[0].firstMonthNet, 11136.55);
});

test('回忆词命中才注入，普通提问不注入', () => {
  assert.ok(store.hint('上次昆明那个再算一次', '').includes('历史测算结果清单'));
  assert.strictEqual(store.hint('昆明月薪15K到手多少', ''), '', '普通提问不塞历史');
  assert.ok(store.hint('帮我算南方的工资', 'cn450100').includes('南宁'), '同城重复问要带上历史');
});

test('清单渲染包含关键结论与口径', () => {
  const list = store.renderList(store.byCity('cn530100'));
  assert.ok(list.includes('昆明'));
  assert.ok(list.includes('11136.55'));
  assert.ok(list.includes('按最低基数'));
  assert.ok(list.includes('公积金5%'));
});

test('追问记录不产生数字，但保留痕迹', () => {
  store.append({ question: '我要算工资', asked: true, cityKey: '' });
  const list = store.renderList(store.list({ limit: 5 }));
  assert.ok(list.includes('追问过用户'));
});

test('list 支持 limit 与天数字段，字段不为空', () => {
  const items = store.list({ limit: 2 });
  assert.ok(items.length <= 2);
  for (const r of items) {
    assert.ok(r.id && r.at);
  }
});
