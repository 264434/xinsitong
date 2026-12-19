'use strict';

const { test, expect } = require('@playwright/test');
const { mockChat } = require('./mock-chat');

test.describe('导出结果的可点开入口', () => {
  test('exportReport 成功后卡片出现报告链接', async ({ page }) => {
    await mockChat(page, [
      [
        ['tool_start', { name: 'exportReport', args: { title: '杭州 22K 报告' } }],
        ['tool_end', { result: { ok: true, url: '/exports/demo.html', bytes: 1024 } }],
        ['final', { content: '报告已生成：/exports/demo.html', r: 1 }],
        ['done', {}]
      ]
    ]);

    await page.goto('/');
    await page.locator('#input').fill('导出这份报告');
    await page.locator('.send-btn').click();

    const card = page.locator('.step');
    await expect(card).toHaveAttribute('data-state', 'done');
    await expect(card.locator('.step-label')).toHaveText('导出报告');
    await expect(card.locator('.step-sub')).toHaveText('完成');

    // 卡片默认折叠，展开后才看得到结果与下载入口
    await card.locator('.step-head').click();
    await expect(card).toHaveAttribute('data-open', 'true');

    const link = card.locator('.step-link');
    await expect(link).toBeVisible();
    await expect(link).toHaveAttribute('href', /\/exports\/demo\.html$/);
    await expect(link).toHaveText('打开报告 ↗');
  });

  test('exportToFeishu 返回带 documentId 的链接文案为飞书文档', async ({ page }) => {
    await mockChat(page, [
      [
        ['tool_start', { name: 'exportToFeishu', args: { title: '杭州 22K 报告' } }],
        [
          'tool_end',
          {
            result: {
              ok: true,
              url: 'https://feishu.cn/docx/abc123',
              documentId: 'abc123'
            }
          }
        ],
        ['final', { content: '已写入飞书文档', r: 1 }],
        ['done', {}]
      ]
    ]);

    await page.goto('/');
    await page.locator('#input').fill('发到飞书文档');
    await page.locator('.send-btn').click();

    const link = page.locator('.step .step-link');
    await expect(link).toHaveText('打开飞书文档 ↗');
    await expect(link).toHaveAttribute('href', 'https://feishu.cn/docx/abc123');  });

  test('工具失败时卡片进入 error 态且不出链接', async ({ page }) => {
    await mockChat(page, [
      [
        ['tool_start', { name: 'exportToFeishu', args: {} }],
        ['tool_end', { result: { error: '未配置飞书应用', needConfig: true } }],
        ['final', { content: '飞书未配置，可改用本地导出。', r: 1 }],
        ['done', {}]
      ]
    ]);

    await page.goto('/');
    await page.locator('#input').fill('发到飞书');
    await page.locator('.send-btn').click();

    const card = page.locator('.step');
    await expect(card).toHaveAttribute('data-state', 'error');
    await expect(card.locator('.step-sub')).toHaveText('失败');
    await expect(card.locator('.step-link')).toHaveCount(0);
  });
});
