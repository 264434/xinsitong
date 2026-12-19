'use strict';
const feishu = require('../feishu.js');
const tasks = require('../tasks.js');

const schema = {
  type: 'function',
  function: {
    name: 'exportToFeishu',
    description: '把本次对话的薪酬结论导出为一份飞书云文档，返回文档链接。用户说「发到飞书」「存到飞书文档」「同步到飞书」时必须调用本工具，不要让用户自己复制。markdown 传完整报告内容。',
    parameters: {
      type: 'object',
      properties: {
        title: { type: 'string', description: '飞书文档标题，如「杭州 22K offer 到手测算」' },
        markdown: { type: 'string', description: '文档正文，Markdown 格式，可含标题、列表、表格' }
      },
      required: ['title', 'markdown']
    }
  }
};

/**
 * 导出走异步任务：飞书接口慢的时候不再顶着单次请求预算。
 * 执行器只干一件事——把标题和正文交给飞书，返回文档信息。
 */
tasks.register('export:feishu', async (p) => {
  const r = await feishu.createDoc(String(p.title || '薪事通薪酬报告'), String(p.markdown || ''));
  return { title: r.title, documentId: r.documentId, url: r.url, blocks: r.blocks };
});

// 等一小段时间：正常的飞书导出几百毫秒就回来了，照旧直接把链接给用户；
// 超过这个窗口才转为「已入队，用 taskId 轮询」，避免用户空等。
const WAIT_MS = Number(process.env.EXPORT_WAIT_MS) || 15000;
const CONFIG_KEYS = ['FEISHU_APP_ID', 'FEISHU_APP_SECRET', 'FEISHU_FOLDER_TOKEN'];

async function run(args) {
  const title = String(args.title || '薪事通薪酬报告').trim();
  const markdown = String(args.markdown || '').trim();
  if (!markdown) return { error: 'markdown 不能为空，请把报告正文一起传入' };

  const sub = tasks.submit({ type: 'export:feishu', payload: { title, markdown }, label: '导出飞书：' + title });
  if (sub.error) return sub;

  const t = await tasks.waitFor(sub.taskId, WAIT_MS);
  if (!t) return { error: '任务已提交但查不到（进程可能重启），请重新导出', code: 'TASK_LOST', taskId: sub.taskId };

  if (t.status === 'done') {
    return Object.assign({ ok: true, taskId: sub.taskId }, t.result, {
      note: '飞书文档已创建，点击链接即可打开。'
    });
  }

  if (t.status === 'failed' || t.status === 'interrupted') {
    const code = (t.error && t.error.code) || 'EXPORT_FAILED';
    const msg = (t.error && t.error.message) || '飞书导出失败';
    return {
      error: msg,
      code,
      taskId: sub.taskId,
      needConfig: code === 'NO_CREDENTIALS' ? CONFIG_KEYS : undefined,
      hint: code === 'NO_CREDENTIALS'
        ? '把生成好的同一份 Markdown 交给 exportReport 先导出本地 HTML，或让用户配置飞书应用后重试。'
        : undefined
    };
  }

  // 还在排队/执行：立即返回 taskId，前端或用户凭它轮询
  return {
    ok: true,
    queued: true,
    taskId: sub.taskId,
    status: t.status,
    poll: '/api/tasks/' + sub.taskId,
    note: '飞书导出仍在进行，稍后用 taskId 查询结果链接；不要把「已排队」说成「已导出」。'
  };
}

module.exports = { schema, run, WAIT_MS };
