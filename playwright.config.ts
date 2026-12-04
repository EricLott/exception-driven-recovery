import { defineConfig } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import path from 'node:path';

const baseURL = 'http://127.0.0.1:4197';
const edge = process.platform === 'win32' && existsSync('C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe');
export default defineConfig({
  testDir: './tests/browser',
  workers: 1,
  fullyParallel: false,
  timeout: 90000,
  use: { baseURL, browserName: 'chromium', channel: process.env.EDR_BROWSER_CHANNEL ?? (edge ? 'msedge' : undefined),
    trace: 'retain-on-failure', screenshot: 'only-on-failure' },
  webServer: {
    command: 'npm start',
    url: baseURL + '/api/health', reuseExistingServer: false, timeout: 120000,
    env: { EDR_PORT: '4197', EDR_DATA: path.resolve('.edr-browser',randomUUID().slice(0, 8)), EDR_SLA_MS:'120000', EDR_PROVIDER:'offline', EDR_ISSUES:'local' }
  }
});
