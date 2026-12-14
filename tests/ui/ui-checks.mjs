import process from 'node:process';
import { defineUiChecks } from '@brainage04/web-ui-checks';
import { PREVIEW_PORT } from './playwright.config.mjs';

defineUiChecks({
  baseURL: `http://127.0.0.1:${PREVIEW_PORT}`,
  routes: ['/', '/who-is-this-kid/', '/404.html'],
  executablePath: process.env.CHROMIUM_PATH,
  outputDir: 'test-results/ui-checks',
});
