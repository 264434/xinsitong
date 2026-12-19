'use strict';

const { test, expect } = require('@playwright/test');
const { mockChat } = require('./mock-chat');

test.describe('Agent 面板与模式', () => {
  test('空态：标题、三条能力、输入框可见', async ({ page }) => {
    await page.goto('/');

    const panel = page.locator('.agent-panel');
    await expect(panel).toBeVisible();
    await expect(panel.locator('.chat-empty h3')).toHaveText('薪事通 Agent');
    await expect(panel.locator('.chat-empty .empty-list li')).toHaveCount(3);
    await expect(panel.locator('#input')).toBeVisible();
    await expect(panel.locator('#modePill')).toBeVisible();
  });

  test('Chat / Agent 切换并持久化到 localStorage', async ({ page }) => {
    await page.goto('/');

    const pill = page.locator('#modePill');
    await expect(pill).toHaveAttribute('data-mode', 'chat');
    await expect(pill.locator('.mode-name')).toHaveText('Chat');

    await pill.click();
    await expect(pill).toHaveAttribute('data-mode', 'agent');
    await expect(pill.locator('.mode-name')).toHaveText('Agent');
    expect(await page.evaluate(() => localStorage.getItem('xsT-agent-mode'))).toBe('agent');

    await page.reload();
    await expect(page.locator('#modePill')).toHaveAttribute('data-mode', 'agent');
  });

  test('发消息：用户气泡、思考过程、流式回答，请求里带 mode', async ({ page }) => {
    const { calls } = await mockChat(page, [
      [
        ['thinking', { t: '正在理解你的 offer…' }],
        ['delta', { t: '到手约 8,000 元。', r: 1 }],
        ['final', { content: '到手约 **8,000 元**。', r: 1 }],
        ['done', {}]
      ]
    ]);

    await page.goto('/');
    await page.locator('#input').fill('深圳 22K 到手多少');
    await page.locator('.send-btn').click();

    await expect(page.locator('.turn.user .bubble')).toHaveText('深圳 22K 到手多少');
    await expect(page.locator('.think')).toBeVisible();
    await expect(page.locator('.answer .md')).toContainText('8,000');
    await expect(page.locator('.chat-empty')).toBeHidden();

    expect(calls).toHaveLength(1);
    expect(calls[0].mode).toBe('chat');
    expect(calls[0].messages.at(-1)).toEqual({ role: 'user', content: '深圳 22K 到手多少' });
  });
});
