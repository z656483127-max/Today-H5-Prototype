const { defineConfig } = require('@playwright/test');
const fs = require('node:fs');
const local = fs.existsSync(__dirname + '/e2e/local.json') ? require('./e2e/local.json') : {};

module.exports = defineConfig({
  testDir: './e2e',
  workers: 1,
  timeout: 180000,
  expect: { timeout: 10000 },
  use: {
    baseURL: 'http://127.0.0.1:3803',
    viewport: { width: 390, height: 844 },
    actionTimeout: 12000,
    launchOptions: { executablePath: local.chromium },
  },
});
