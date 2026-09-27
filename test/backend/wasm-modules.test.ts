import { expect } from 'chai';
import { describe, it } from 'mocha';

import type { LaunchAsset } from '../../src/backend/wasm-modules';
import { wasmModules } from '../../src/backend/wasm-modules';

const file = (filename: string) => ({ filename, hash: 'h' });

const ammo = (data: Record<string, unknown>): LaunchAsset[] => [
    { id: 1, type: 'wasm', preload: true, data: { moduleName: 'Ammo', ...data }, file: file('ammo.wasm.wasm') },
    { id: 2, type: 'script', preload: true, data: {}, file: file('ammo.wasm.js') },
    { id: 3, type: 'script', preload: true, data: {}, file: file('ammo.js') }
];

describe('wasmModules', () => {
    it('lists each wasm asset with its glue and fallback scripts, as hosted launch does', () => {
        expect(wasmModules(ammo({ glueScriptId: 2, fallbackScriptId: 3 }), 'lite')).to.deep.equal([
            {
                moduleName: 'Ammo',
                glueUrl: '/api/assets/files/ammo.wasm.js?id=2&branchId=lite&t=h',
                wasmUrl: '/api/assets/files/ammo.wasm.wasm?id=1&branchId=lite&t=h',
                fallbackUrl: '/api/assets/files/ammo.js?id=3&branchId=lite&t=h',
                preload: true
            }
        ]);
    });

    it('leaves the fallback empty when the asset names none', () => {
        expect(wasmModules(ammo({ glueScriptId: 2 }), 'lite')[0].fallbackUrl).to.equal('');
    });

    it('skips a wasm asset without a module name or glue script', () => {
        expect(wasmModules(ammo({ moduleName: '', glueScriptId: 2 }), 'lite')).to.deep.equal([]);
        expect(wasmModules(ammo({}), 'lite')).to.deep.equal([]);
    });

    it('skips a wasm asset whose glue script is missing or has no file', () => {
        expect(wasmModules(ammo({ glueScriptId: 99 }), 'lite')).to.deep.equal([]);
        const assets = ammo({ glueScriptId: 2 });
        assets[1].file = null;
        expect(wasmModules(assets, 'lite')).to.deep.equal([]);
    });

    it('url-encodes filenames', () => {
        const assets = ammo({ glueScriptId: 2 });
        assets[0].file = file('my ammo.wasm');
        expect(wasmModules(assets, 'lite')[0].wasmUrl).to.equal(
            '/api/assets/files/my%20ammo.wasm?id=1&branchId=lite&t=h'
        );
    });
});
