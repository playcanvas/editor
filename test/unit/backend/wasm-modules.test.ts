import { expect } from 'chai';
import { describe, it } from 'mocha';

import type { LaunchAsset } from '../../../src/backend/wasm-modules';
import { engineScripts, wasmModules } from '../../../src/backend/wasm-modules';

const file = (filename: string) => ({ filename, hash: 'h' });

const ammo = (data: Record<string, unknown>): LaunchAsset[] => [
    { id: 1, type: 'wasm', preload: true, data: { moduleName: 'Ammo', ...data }, file: file('ammo.wasm.wasm') },
    { id: 2, type: 'script', preload: true, data: {}, file: file('ammo.wasm.js') },
    { id: 3, type: 'script', preload: true, data: {}, file: file('ammo.js') }
];

describe('wasmModules', () => {
    it('lists each wasm asset with its glue and fallback scripts, as hosted launch does', () => {
        expect(wasmModules(ammo({ glueScriptId: 2, fallbackScriptId: 3 }), 'main')).to.deep.equal([
            {
                moduleName: 'Ammo',
                glueUrl: '/api/assets/files/ammo.wasm.js?id=2&branchId=main&t=h',
                wasmUrl: '/api/assets/files/ammo.wasm.wasm?id=1&branchId=main&t=h',
                fallbackUrl: '/api/assets/files/ammo.js?id=3&branchId=main&t=h',
                preload: true
            }
        ]);
    });

    it('leaves the fallback empty when the asset names none', () => {
        expect(wasmModules(ammo({ glueScriptId: 2 }), 'main')[0].fallbackUrl).to.equal('');
    });

    it('skips a wasm asset without a module name or glue script', () => {
        expect(wasmModules(ammo({ moduleName: '', glueScriptId: 2 }), 'main')).to.deep.equal([]);
        expect(wasmModules(ammo({}), 'main')).to.deep.equal([]);
    });

    it('skips a wasm asset whose glue script is missing or has no file', () => {
        expect(wasmModules(ammo({ glueScriptId: 99 }), 'main')).to.deep.equal([]);
        const assets = ammo({ glueScriptId: 2 });
        assets[1].file = null;
        expect(wasmModules(assets, 'main')).to.deep.equal([]);
    });

    it('url-encodes filenames', () => {
        const assets = ammo({ glueScriptId: 2 });
        assets[0].file = file('my ammo.wasm');
        expect(wasmModules(assets, 'main')[0].wasmUrl).to.equal(
            '/api/assets/files/my%20ammo.wasm?id=1&branchId=main&t=h'
        );
    });
});

const script = (id: number, loadingType: number, extra: Partial<LaunchAsset> = {}): LaunchAsset => ({
    id,
    type: 'script',
    data: { loadingType },
    file: file(`s${id}.js`),
    ...extra
});

const url = (id: number) => ({ url: `/api/assets/files/s${id}.js?id=${id}&branchId=main&t=h` });

describe('engineScripts', () => {
    it('lists external scripts, then before and after engine assets in script order, as hosted launch does', () => {
        const assets = [script(1, 1), script(2, 2), script(3, 1), script(4, 0), script(5, 2)];
        expect(
            engineScripts(assets, { externalScripts: ['https://x/a.js', ''], scripts: [3, 1, 5, 2] }, 'main')
        ).to.deep.equal({
            before: [{ url: 'https://x/a.js' }, url(3), url(1)],
            after: [url(5), url(2)]
        });
    });

    it('skips excluded and fileless scripts', () => {
        const assets = [script(1, 1, { exclude: true }), script(2, 2, { file: null })];
        expect(engineScripts(assets, {}, 'main')).to.deep.equal({ before: [], after: [] });
    });

    it('lists nothing for a legacy scripts project', () => {
        expect(
            engineScripts([script(1, 1)], { useLegacyScripts: true, externalScripts: ['a.js'] }, 'main')
        ).to.deep.equal({
            before: [],
            after: []
        });
    });
});
