'use strict';
/**
 * 用量日报：按天聚合 data/usage/*.jsonl
 *
 *   node scripts/usage-report.js              最近 7 天
 *   node scripts/usage-report.js --days 30
 *   node scripts/usage-report.js --json       机器可读（接监控用）
 *
 * 单价从环境变量读（元 / 千 token）：USAGE_PRICE_INPUT / USAGE_PRICE_OUTPUT。
 * 没配就不显示成本，绝不编一个价格出来。
 */

const usage = require('../server/usage.js');

function arg(name, dflt) {
  const i = process.argv.indexOf(name);
  return i > 0 && process.argv[i + 1] && !process.argv[i + 1].startsWith('--') ? process.argv[i + 1] : dflt;
}

function main() {
  const days = Number(arg('--days', 7));
  const prices = {
    input: Number(process.env.USAGE_PRICE_INPUT) || 0,
    output: Number(process.env.USAGE_PRICE_OUTPUT) || 0
  };
  const rows = usage.report(days, prices);
  const total = usage.aggregate(
    rows.length ? rows.flatMap(r => usage.read(r.day)) : [],
    prices
  );

  if (process.argv.includes('--json')) {
    console.log(JSON.stringify({ days: rows, total }, null, 2));
    return;
  }

  if (!rows.length) {
    console.log('还没有用量记录（' + usage.DIR + ' 为空）。先跑几次问答再回来看。');
    return;
  }

  const head = ['日期', '问答', '工具调用', '429', '重试', '平均耗时', 'prompt', 'completion', '成本(元)'];
  const body = rows.map(r => [
    r.day,
    r.runs,
    r.calls,
    r.rateLimited,
    r.retries,
    r.avgMs + 'ms',
    r.promptTokens,
    r.completionTokens,
    r.cost === null ? '-' : r.cost.toFixed(4)
  ]);
  const widths = head.map((h, i) => Math.max(h.length, ...body.map(b => String(b[i]).length)));
  const line = cells => cells.map((c, i) => String(c).padEnd(widths[i])).join('  ');

  console.log(line(head));
  console.log(widths.map(w => '-'.repeat(w)).join('  '));
  for (const b of body) console.log(line(b));
  console.log(widths.map(w => '-'.repeat(w)).join('  '));
  console.log(line(['合计', total.runs, total.calls, total.rateLimited, total.retries, total.avgMs + 'ms', total.promptTokens, total.completionTokens, total.cost === null ? '-' : total.cost.toFixed(4)]));
  if (total.cost === null) {
    console.log('\n提示：未配置单价（USAGE_PRICE_INPUT / USAGE_PRICE_OUTPUT，单位 元/千 token），成本列不计算。');
  }
}

main();
