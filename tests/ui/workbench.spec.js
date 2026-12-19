'use strict';

const { test, expect } = require('@playwright/test');

test.describe('页面骨架与工作台', () => {
  test('首屏渲染：品牌、4 个 tab、首月实发是真实数字', async ({ page }) => {
    const errors = [];
    const badResponses = [];
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('console', (m) => {
      // 浏览器自动请求 favicon 的 404 不算脚本错误，由下面的响应断言单独管
      if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errors.push(m.text());
    });
    page.on('response', (r) => {
      if (r.status() >= 400) badResponses.push(r.status() + ' ' + r.url());
    });

    await page.goto('/');

    await expect(page.locator('header .brand')).toContainText('薪事通');
    await expect(page.locator('.tabs .tab')).toHaveCount(4);
    await expect(page.locator('.workbench')).toBeVisible();
    await expect(page.locator('#gross')).toHaveValue('10000');

    // count-up 动画结束后必须落在正数，不能停在 0
    await expect
      .poll(
        async () => {
          const t = await page.locator('#netFirst').innerText();
          return Number(String(t).replace(/[^\d.]/g, ''));
        },
        { timeout: 10000 }
      )
      .toBeGreaterThan(0);

    expect(errors, '首屏不应有 JS 错误').toEqual([]);
    // 除 favicon 外，静态资源与接口都不该 4xx/5xx
    expect(
      badResponses.filter((u) => !/\/favicon\.ico/.test(u)),
      '首屏不应有失败请求'
    ).toEqual([]);
  });

  test('切换 tab：视图与 aria-selected 同步', async ({ page }) => {
    await page.goto('/');

    await page.locator('.tab[data-view="compare"]').click();
    await expect(page.locator('#view-compare')).toBeVisible();
    await expect(page.locator('#view-calc')).not.toBeVisible();
    await expect(page.locator('.tab[data-view="compare"]')).toHaveAttribute('aria-selected', 'true');
    await expect(page.locator('.tab[data-view="calc"]')).toHaveAttribute('aria-selected', 'false');

    await page.locator('.tab[data-view="calc"]').click();
    await expect(page.locator('#view-calc')).toBeVisible();
    await expect(page.locator('#view-compare')).not.toBeVisible();
  });

  test('390px 移动端无横向溢出', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/');

    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth
    );
    expect(overflow, '移动端不应出现横向滚动').toBeLessThanOrEqual(1);

    await expect(page.locator('.send-btn')).toBeVisible();
  });
});
