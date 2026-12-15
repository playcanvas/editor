import { registerHooks } from 'node:module';
import { pathToFileURL } from 'node:url';

import { expect } from 'chai';
import { before, describe, it } from 'mocha';
import sinon from 'sinon';

import type { driver as Driver } from '../../../../src/editor/driver/driver';
import { History } from '../../../../src/editor-api/history';

const SRC = pathToFileURL(`${process.cwd()}/src/`).href;

// resolve the @/ alias the driver modules import with
registerHooks({
    resolve: (spec, ctx, next) => next(spec.startsWith('@/') ? `${SRC}${spec.slice(2)}.ts` : spec, ctx)
});

const history = new History();

const action = (name: string, undo: () => unknown = sinon.spy()) => ({ name, undo, redo: sinon.spy(), combine: false });

describe('driver history', () => {
    let driver: typeof Driver;

    before(async () => {
        // driver modules read the editor global on import
        Object.assign(globalThis, { editor: { api: { globals: { history } }, call: () => null } });
        ({ driver } = await import('../../../../src/editor/driver/driver'));
        await import('../../../../src/editor/driver/editor');
    });

    it('reports canUndo after undo while actions remain', async () => {
        ['a', 'b', 'c'].forEach((name) => history.add(action(name)));

        const res = await driver.call('history:undo');
        expect(res.data).to.deep.equal({ undone: true, canUndo: true, canRedo: true });
    });

    it('reports canRedo after redo while actions remain', async () => {
        await history.undo();

        const res = await driver.call('history:redo');
        expect(res.data).to.deep.equal({ redone: true, canUndo: true, canRedo: true });
    });

    it('waits for an async undo before reporting', async () => {
        history.clear();
        const undo = sinon.spy();
        history.add(action('async', () => new Promise((resolve) => setTimeout(() => resolve(undo())))));

        const res = await driver.call('history:undo');
        expect(undo.calledOnce).to.equal(true);
        expect(res.data).to.deep.equal({ undone: true, canUndo: false, canRedo: true });
    });
});
