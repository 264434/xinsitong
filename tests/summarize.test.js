/**
 * 滚动摘要单测（mock 全局 fetch，不联网）
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert');

const { summarizeDropped, parseJson, renderMemo } = require('../server/summarize.js');

const WEAK = { provider: 'zhipu', baseURL: 'https://weak.example/v4', apiKey: 'k2', model: 'glm-4-flash' };
const STRONG = { provider: 'zhipu', baseURL: 'https://strong.example/v4', apiKey: 'k2', model: 'glm-4.5-flash' };

const okBody = text => ({ choices: [{ message: { role: 'assistant', content: text } }] });

function withFetch(fake, fn) {
  const original = global.fetch;
  global.fetch = fake;
  return Promise.resolve().then(fn).finally(() => { global.fetch = original; });
}

/** 造 n 轮对话；长轮次用来越过 200 token 门槛 */
function turns(n, chars = 220) {
  const out = [];
  for (let i = 0; i < n; i++) {
    out.push({ role: 'user', content: `第${i + 1}轮问题：` + '问'.repeat(chars) });
    out.push({ role: 'assistant', content: `第${i + 1}轮回答：` + '答'.repeat(chars) });
  }
  return out;
}

test('轮数没超上限：直接跳过，不调模型', async () => {
  await withFetch(async () => assert.fail('不该调用模型'), async () => {
    const r = await summarizeDropped(turns(3), { keepTurns: 4, targets: [WEAK] });
    assert.strictEqual(r.memo, '');
    assert.strictEqual(r.skipped, true);
    assert.strictEqual(r.tokens, 0);
  });
});

test('被丢弃内容太少（<200 token）：跳过，省一次调用', async () => {
  await withFetch(async () => assert.fail('不该调用模型'), async () => {
    const msgs = [
      { role: 'user', content: '你好' },
      { role: 'assistant', content: '你好，我是薪事通' }
    ].concat(turns(4, 220));
    const r = await summarizeDropped(msgs, { keepTurns: 4, targets: [WEAK] });
    assert.strictEqual(r.memo, '');
    assert.strictEqual(r.skipped, true);
  });
});

test('正常摘要：用便宜快的 flash 模型，产出带标签的纪要', async () => {
  const urls = [];
  const models = [];
  await withFetch(async (url, init) => {
    urls.push(url);
    models.push(JSON.parse(init.body).model);
    return {
      ok: true,
      status: 200,
      text: async () => JSON.stringify(okBody(JSON.stringify({
        confirmed: ['月薪 20000', '上海'],
        rejected: ['不强推年终奖'],
        open: []
      })))
    };
  }, async () => {
    const r = await summarizeDropped(turns(6), { keepTurns: 4, targets: [WEAK, STRONG] });
    assert.strictEqual(urls.length, 1);
    assert.ok(urls[0].includes('weak.example'), '应打到 flash 模型');
    assert.strictEqual(models[0], 'glm-4-flash');
    assert.strictEqual(r.skipped, false);
    assert.ok(r.memo.includes('更早对话纪要'));
    assert.ok(r.memo.includes('已确认：月薪 20000；上海'));
    assert.ok(r.memo.includes('已排除：不强推年终奖'));
    assert.ok(!r.memo.includes('待确认'), '空字段不该出现在纪要里');
    assert.ok(r.tokens > 0);
  });
});

test('目标链里没有 flash：退回最后一个目标', async () => {
  const models = [];
  await withFetch(async (url, init) => {
    models.push(JSON.parse(init.body).model);
    return { ok: true, status: 200, text: async () => JSON.stringify(okBody('{"confirmed":["上海"]}')) };
  }, async () => {
    await summarizeDropped(turns(6), {
      keepTurns: 4,
      targets: [
        { provider: 'p', baseURL: 'https://a.example/v1', apiKey: 'k', model: 'big-a' },
        { provider: 'p', baseURL: 'https://b.example/v1', apiKey: 'k', model: 'big-b' }
      ]
    });
    assert.deepStrictEqual(models, ['big-b']);
  });
});

test('模型输出带 ```json 包裹也能解析', async () => {
  await withFetch(async () => ({
    ok: true,
    status: 200,
    text: async () => JSON.stringify(okBody('```json\n{"confirmed":["北京"],"rejected":[],"open":["是否含公积金"]}\n```'))
  }), async () => {
    const r = await summarizeDropped(turns(5), { keepTurns: 4, targets: [WEAK] });
    assert.ok(r.memo.includes('已确认：北京'));
    assert.ok(r.memo.includes('待确认：是否含公积金'));
  });
});

test('上游报错：不抛出，降级为空纪要', async () => {
  await withFetch(async () => ({
    ok: false,
    status: 429,
    text: async () => JSON.stringify({ error: { message: '访问量过大' } })
  }), async () => {
    const r = await summarizeDropped(turns(6), { keepTurns: 4, targets: [WEAK] });
    assert.strictEqual(r.memo, '');
    assert.strictEqual(r.skipped, false);
    assert.ok(r.error, '应记录降级原因');
  });
});

test('模型乱答：解析不出 JSON 就当没有摘要', async () => {
  await withFetch(async () => ({
    ok: true,
    status: 200,
    text: async () => JSON.stringify(okBody('这段历史主要在聊薪资，没有更多信息。'))
  }), async () => {
    const r = await summarizeDropped(turns(6), { keepTurns: 4, targets: [WEAK] });
    assert.strictEqual(r.memo, '');
  });
});

test('没有可用目标：跳过而不是报错', async () => {
  await withFetch(async () => assert.fail('不该调用模型'), async () => {
    const r = await summarizeDropped(turns(6), { keepTurns: 4, targets: [] });
    assert.strictEqual(r.memo, '');
    assert.strictEqual(r.skipped, true);
  });
});

test('parseJson / renderMemo 边界', () => {
  assert.strictEqual(parseJson('nothing'), null);
  assert.strictEqual(parseJson('{"a":1}').a, 1);
  assert.strictEqual(renderMemo({ confirmed: [], rejected: [], open: [] }), '');
});

test('全角引号/逗号（glm-4-flash 实际写法）也能解析', () => {
  const raw = '{"confirmed":["上海、月薪 20000"],“rejected”:[],“open”[]}';
  const obj = parseJson(raw);
  assert.ok(obj, '应能修复后解析');
  assert.deepStrictEqual(obj.confirmed, ['上海、月薪 20000']);
  assert.deepStrictEqual(obj.rejected, []);
});

test('漏冒号这种烂格式也能兜住（实测出现过）', () => {
  const raw = '{"confirmed":["上海、月薪 20000","首月到手 18285"],“rejected”:[],“open”[]}';
  const obj = parseJson(raw);
  assert.ok(obj);
  assert.strictEqual(obj.confirmed.length, 2);
  assert.deepStrictEqual(obj.open, []);
});

test('数组元素是对象时压成短句（小模型常见写法）', () => {
  const memo = renderMemo({ confirmed: [{ slot: '工号', value: '8848' }, { 公司: '星河科技' }], open: [] });
  assert.ok(memo.includes('已确认：工号 8848；星河科技'));
});
