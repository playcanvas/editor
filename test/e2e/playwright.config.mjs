import { fileURLToPath } from 'node:url';

import { defineConfig } from '@playwright/test';

import { AUTH_STATES, BROWSERS, LOCAL_FRONTEND, OFFLINE, OFFLINE_ORIGIN, OFFLINE_WORKERS } from './lib/config';

// stamp the run so every entity a worker creates is traceable and collision free
process.env.E2E_RUN_ID ??= process.env.GITHUB_RUN_ID ?? Date.now().toString(36);

const CHROME_ARGS = [
    '--disable-web-security',
    '--ignore-gpu-blocklist',
    '--use-gl=angle',
    '--use-angle=default'
];

/**
 * @see https://playwright.dev/docs/test-configuration
 */
export default defineConfig({
    timeout: 2 * 60 * 1000,
    testDir: './specs',
    fullyParallel: false, // tests in a file share the worker project fixture
    forbidOnly: true,
    failOnFlakyTests: true,
    retries: 0,
    workers: OFFLINE ? OFFLINE_WORKERS : AUTH_STATES.length, // one account per online worker
    // outputs stay beside this config, not the package.json playwright defaults to
    outputDir: './test-results',
    reporter: [['list'], ['html', { open: 'never', outputFolder: './playwright-report' }], ['json', { outputFile: 'test-results/results.json' }]],
    webServer: OFFLINE || LOCAL_FRONTEND ? {
        command: 'npx vite preview',
        cwd: process.env.PC_FRONTEND_DIR ?? fileURLToPath(new URL('../..', import.meta.url)),

        // offline also needs the local backend, which an `--mode online` build leaves out
        url: OFFLINE ? `${OFFLINE_ORIGIN}/js/backend/worker.js` : 'http://localhost:3487/js/editor.js',
        reuseExistingServer: !process.env.CI
    } : undefined,
    use: {
        // local backend serves a self-signed cert that node's request api rejects (chromium
        // trusts it via the keychain); harmless for dev/prod which have valid certs
        ignoreHTTPSErrors: true,
        // shared contexts retain per-test traces; video needs a context per test
        trace: 'retain-on-failure',
        video: 'off',
        screenshot: 'only-on-failure'
    },
    projects: [
        {
            name: 'auth',
            testMatch: /auth\.setup\.ts/,
            use: {
                browserName: 'chromium',
                storageState: AUTH_STATES[0],
                launchOptions: {
                    args: CHROME_ARGS
                }
            }
        },
        ...BROWSERS.map(browserName => ({
            name: browserName,
            use: {
                browserName,

                // headless firefox gets no webgl on linux, so ci runs it headed on a virtual display
                headless: !(browserName === 'firefox' && process.platform === 'linux'),
                storageState: AUTH_STATES[0],
                launchOptions: {
                    args: browserName === 'chromium' ? CHROME_ARGS : []
                }
            },
            dependencies: ['auth']
        }))
    ]
});
