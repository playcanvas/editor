import { fileURLToPath } from 'node:url';

import type { BrowserContextOptions } from '@playwright/test';
import { config } from 'dotenv';

config({ path: fileURLToPath(new URL('../.env', import.meta.url)) });

export type SearchParams = Record<string, string | number | boolean>;

export const HOST = process.env.PC_HOST ?? 'playcanvas.com';
export const LOGIN_HOST = process.env.PC_LOGIN_HOST ?? 'login.playcanvas.com';
export const LAUNCH_HOST = process.env.PC_LAUNCH_HOST ?? 'launch.playcanvas.com';
export const LOCAL_FRONTEND = process.env.PC_LOCAL_FRONTEND === 'true';
export const HEADER_NAME = process.env.PC_HEADER_NAME ?? '';
export const HEADER_VALUE = process.env.PC_HEADER_VALUE ?? '';
export const OFFLINE = process.env.PC_BACKEND === 'offline';

// one project per browser; the monorepo image installs chromium alone, so others are opt in
export const BROWSERS = (process.env.PC_BROWSERS ?? 'chromium').split(',') as ('chromium' | 'firefox' | 'webkit')[];

// vite preview serves the offline shells and backend here
export const OFFLINE_ORIGIN = 'http://localhost:3487';

// the seed's blank scene, the offline stand-in for a new project's default scene
export const OFFLINE_SCENE_ID = 1;

// each context runs its own seeded backend, so workers stay apart without accounts
export const OFFLINE_WORKERS = 2;

const ORIGIN = OFFLINE ? OFFLINE_ORIGIN : `https://${HOST}`;

export const AUTH_STATES: BrowserContextOptions['storageState'][] = OFFLINE ? [{ cookies: [], origins: [] }] : (() => {
    const parts = HOST.split('.');
    if (parts.length < 2) {
        throw new Error(`Invalid HOST: ${HOST}`);
    }
    const cookies = (process.env.PC_COOKIE_VALUE ?? '').split(',').map(value => value.trim());
    return cookies.map((value) => {
        return {
            cookies: [{
                name: process.env.PC_COOKIE_NAME ?? 'pc_auth',
                value,
                domain: `.${parts.slice(-2).join('.')}`,
                path: '/',
                expires: -1,
                httpOnly: true,
                secure: true,
                sameSite: 'Lax'
            }],
            origins: []
        };
    });
})();

const queryString = (params: SearchParams) => {
    const preset = [];
    if (LOCAL_FRONTEND && !OFFLINE) {
        preset.push('use_local_frontend');
    }
    return preset.concat(Object.entries(params).map(([key, value]) => {
        if (value === undefined) {
            return key;
        }
        return `${key}=${value}`;
    })).join('&');
};

export const editorBlankUrl = (params: SearchParams = {}) => {
    return `${ORIGIN}/editor?${queryString(params)}`;
};
export const editorUrl = (projectId: number, params: SearchParams = {}) => {
    return `${ORIGIN}/editor/project/${projectId}?${queryString(params)}`;
};
export const editorSceneUrl = (sceneId: number, params: SearchParams = {}) => {
    return `${ORIGIN}/editor/scene/${sceneId}?${queryString(params)}`;
};
export const codeEditorUrl = (projectId: number, params: SearchParams = {}) => {
    return `${ORIGIN}/editor/code/${projectId}?${queryString(params)}`;
};
export const launchSceneUrl = (sceneId: number, params: SearchParams = {}) => {
    // offline serves launch pages from the root, as the launch host does
    const base = OFFLINE ? ORIGIN : `https://${LAUNCH_HOST}`;
    return `${base}/${sceneId}?${queryString(params)}`;
};
