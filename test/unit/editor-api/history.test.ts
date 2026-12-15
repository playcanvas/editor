import { expect } from 'chai';
import { describe, it } from 'mocha';
import sinon from 'sinon';

import { History } from '../../../src/editor-api/history';

const delayed = (fn: () => void) => () =>
    new Promise<void>((resolve) =>
        setTimeout(() => {
            fn();
            resolve();
        })
    );

describe('history api', () => {
    it('returns a promise from undo() and redo()', async () => {
        const history = new History();
        const undo = sinon.spy();
        const redo = sinon.spy();
        history.add({ name: 'action', undo, redo, combine: false });

        const undone = history.undo();
        expect(undone).to.be.instanceOf(Promise);
        await undone;
        expect(undo.calledOnce).to.equal(true);
        expect(history.canUndo).to.equal(false);

        const redone = history.redo();
        expect(redone).to.be.instanceOf(Promise);
        await redone;
        expect(redo.calledOnce).to.equal(true);
        expect(history.canRedo).to.equal(false);
    });

    it('reverts state and updates canUndo after awaiting undo()', async () => {
        const history = new History();
        let value = 1;
        history.add({
            name: 'set value',
            undo: () => {
                value = 0;
            },
            redo: () => {
                value = 1;
            },
            combine: false
        });

        expect(history.canUndo).to.equal(true);
        await history.undo();
        expect(value).to.equal(0);
        expect(history.canUndo).to.equal(false);
    });

    it('runs a second undo after the first one is awaited', async () => {
        const history = new History();
        const undoFirst = sinon.spy();
        const undoSecond = sinon.spy();
        history.add({ name: 'first', undo: undoFirst, redo: sinon.spy(), combine: false });
        history.add({ name: 'second', undo: delayed(undoSecond), redo: sinon.spy(), combine: false });

        await history.undo();
        expect(undoSecond.calledOnce).to.equal(true);
        expect(undoFirst.called).to.equal(false);

        await history.undo();
        expect(undoFirst.calledOnce).to.equal(true);
        sinon.assert.callOrder(undoSecond, undoFirst);
        expect(history.canUndo).to.equal(false);
    });
});
