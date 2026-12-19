'use strict';

const { defineConfig } = require('@playwright/test');

/**
 * 前端测试：使用 Playwright 自带的 Chromium（已用 npmmirror 镜像安装到 ms-playwright），
 * 不依赖本机 Chrome 版本，跨机器结果稳定。服务由 webServer 拉起；本机 3000 在跑时直接复用。
 * 重装 / 换机时：PLAYWRIGHT_DOWNLOAD_HOST=https://npmmirror.com/mirrors/playwright npx playwright install chromium
 */
module.exports = defineConfig({
  testDir: './tests/ui',
  timeout: 30000,
  expect: { timeout: 8000 },
  workers: 1,
  fullyParallel: false,
  reporter: [['list']],
  outputDir: 'test-results',
  use: {
    baseURL: 'http://127.0.0.1:3000',
    headless: true,
    viewport: { width: 1440, height: 900 },
    actionTimeout: 10000,
    trace: 'retain-on-failure'
  },
  webServer: {
    command: 'node server/index.js',
    url: 'http://127.0.0.1:3000/api/config',
    reuseExistingServer: true,
    timeout: 60000
  }
});
