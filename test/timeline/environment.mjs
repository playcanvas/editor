import { chromium } from '@playwright/test';
import { preview } from 'vite';

export function launchBrowser(args = []) {
    return chromium.launch({ channel: process.env.TIMELINE_BROWSER_CHANNEL || 'chromium', args });
}

export function serve(root) {
    return preview({
        ...(root && { root, configFile: false }),
        preview: { host: '127.0.0.1', port: 0 }
    });
}
