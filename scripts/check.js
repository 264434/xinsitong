'use strict';
/**
 * 一条命令跑完全部校验（交付/改动前用）
 *
 *   node scripts/check.js          单测 + 数值基线回归（不花钱）
 *   node scripts/check.js --live   再叠加 20 条端到端正确率（约 20 次上游调用）
 *
 * 任一步失败即返回非 0，可直接挂在提交钩子或 CI 上。
 */

const { spawnSync } = require('child_process');
const path = require('path');

const ROOT = path.join(__dirname, '..');

function step(label, args) {
  console.log('\n=== ' + label + ' ===');
  const r = spawnSync(process.execPath, args, { stdio: 'inherit', cwd: ROOT });
  if (r.error) {
    console.error('启动失败：', r.error.message);
    return false;
  }
  return r.status === 0;
}

const live = process.argv.includes('--live');

const steps = [
  ['单元测试', ['--test', 'tests/']],
  ['数值基线回归（工具直算，不调用上游）', ['scripts/eval.js']]
];
if (live) steps.push(['端到端正确率（20 条真实调用）', ['scripts/eval.js', '--live']]);

let ok = true;
const failed = [];
for (const [label, args] of steps) {
  if (!step(label, args)) {
    ok = false;
    failed.push(label);
  }
}

console.log('\n=== 汇总 ===');
console.log(ok
  ? '全部通过：' + steps.map(s => s[0]).join(' / ')
  : '失败项：' + failed.join(' / '));
process.exit(ok ? 0 : 1);
