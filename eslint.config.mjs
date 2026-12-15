import typescriptConfig from '@playcanvas/eslint-config/typescript';

const API_URL_MESSAGE =
    'Build api urls on config.url.api (launch asset files on config.url.launch), not a literal /api/.';

const esmJsConfig = {
    files: ['**/*.mjs'],
    rules: {
        'import-x/no-named-as-default': 'off'
    }
};

export default [
    ...typescriptConfig,
    esmJsConfig,
    {
        files: [
            'src/core/**/*.ts',
            'src/common/**/*.ts',
            'src/editor/**/*.ts',
            'src/code-editor/**/*.ts',
            'src/launch/**/*.ts',
            'src/projects/**/*.ts',
            'src/plugins/**/*.ts'
        ],
        rules: {
            'no-unused-expressions': ['error', { allowTaggedTemplates: true }]
        }
    },
    {
        files: ['src/**/*.ts'], // api urls come from the page config
        ignores: ['src/sw/**', 'src/backend/**'], // hosted's url map, and the local backend that answers the api
        rules: {
            'no-restricted-syntax': [
                'error',
                { selector: 'Literal[value=/(^|url\\()\\/api\\//]', message: API_URL_MESSAGE },
                { selector: 'TemplateElement[value.raw=/(^|url\\()\\/api\\//]', message: API_URL_MESSAGE }
            ]
        }
    },
    {
        // deferred during @playcanvas/eslint-config v3 migration — fix incrementally
        rules: {
            '@typescript-eslint/no-explicit-any': 'warn',
            '@typescript-eslint/no-unused-vars': 'warn'
        }
    },
    {
        ignores: [
            '.claude/**',
            '.playwright-mcp/**',
            'src/realtime/share.uncompressed.js', // added when serving
            'src/wasm/**/*.js',
            'static/export/**', // hosted's project export templates and runtime files, verbatim
            'static/js/**', // vendored verbatim from hosted's shells
            'static/module/**', // hosted's wasm modules and its fact and exrs builds, verbatim
            'test/unit/backend/download/fixtures/**', // hosted's download output, verbatim
            'test/e2e/specs/fixtures/files/**', // vendored test assets, verbatim
            'test/e2e/.editor-api-types/**',
            'test/e2e/playwright-report/**',
            'test/e2e/test-results/**'
        ]
    }
];
