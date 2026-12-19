'use strict';

const { test, expect } = require('@playwright/test');
const { mockChat } = require('./mock-chat');

test.describe('缺参数时的 askUser 追问', () => {
  test('弹 3 个候选 + 自己补充，点选后追问消失并继续作答', async ({ page }) => {
    const { calls } = await mockChat(page, [
      [
        ['ask', { question: '月薪大概是多少？', options: ['8K-15K', '15K-25K', '25K-40K'] }],
        ['done', {}]
      ],
      [
        ['delta', { t: '按 20K 估算，到手约 14,600 元。', r: 1 }],
        ['final', { content: '按 20K 估算，到手约 14,600 元。', r: 1 }],
        ['done', {}]
      ]
    ]);

    await page.goto('/');
    await page.locator('#modePill').click(); // Agent 模式才会追问
    await page.locator('#input').fill('帮我算一下上海 offer');
    await page.locator('.send-btn').click();

    const box = page.locator('.ask-box');
    await expect(box).toBeVisible();
    await expect(box.locator('.ask-q')).toHaveText('月薪大概是多少？');
    await expect(box.locator('.ask-opt')).toHaveCount(4);
    await expect(box.locator('.ask-opt').nth(0)).toHaveText('8K-15K');
    await expect(box.locator('.ask-opt').nth(2)).toHaveText('25K-40K');
    await expect(box.locator('.ask-opt-custom')).toContainText('自己补充');

    await box.locator('.ask-opt').nth(1).click();

    await expect(box.locator('.ask-opt').nth(0)).toBeDisabled();
    await expect.poll(() => calls.length).toBe(2);
    expect(calls[1].messages.at(-1)).toEqual({ role: 'user', content: '15K-25K' });
    expect(calls[1].mode).toBe('agent');

    await expect(page.locator('.answer .md')).toContainText('14,600');
  });

  test('点「自己补充」把输入框预填为 / 等待用户输入', async ({ page }) => {
    await mockChat(page, [
      [['ask', { question: '月薪大概是多少？', options: ['8K-15K', '15K-25K', '25K-40K'] }], ['done', {}]]
    ]);

    await page.goto('/');
    await page.locator('#input').fill('帮我算一下上海 offer');
    await page.locator('.send-btn').click();

    const box = page.locator('.ask-box');
    await expect(box).toBeVisible();
    await box.locator('.ask-opt-custom').click();

    await expect(page.locator('#input')).toHaveValue('/ ');
    await expect(page.locator('#input')).toBeFocused();
    await expect(box.locator('.ask-opt-custom')).toBeDisabled();
  });
});
