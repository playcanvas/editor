import { chromium } from '@playwright/test';

import { AUTH_STATES, HOST } from './lib/config.ts';

const browser = await chromium.launch({
    headless: false
});
const context = await browser.newContext({ storageState: AUTH_STATES[0] });
const page = await context.newPage();
page.on('close', async () => {
    await browser.close();
});

await page.goto(`https://${HOST}`, { waitUntil: 'domcontentloaded' });
