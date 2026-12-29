import { expect } from 'chai';
import { describe, it } from 'mocha';
import { AnimComponent, AnimComponentSystem, AnimStateGraph, Asset, Entity, EventHandler } from 'playcanvas';

import {
    addViewportAnim,
    assignAnimGraph,
    detachPreviousGraph,
    unsetAnimGraph
} from '../../../src/editor/viewport/anim-state-graph';

function fixture() {
    const a = new Asset('A', 'animstategraph');
    const b = new Asset('B', 'animstategraph');
    const registry = new Map([
        [a.id, a],
        [b.id, b]
    ]);
    const assets = { get: (id: number) => registry.get(id), load: () => undefined };
    const entity = new Entity('target');
    const anim = new AnimComponent(
        { app: { assets } } as unknown as ConstructorParameters<typeof AnimComponent>[0],
        entity
    );
    Object.defineProperty(entity, 'anim', { value: anim });
    const loaded: unknown[] = [];
    anim.loadStateGraph = (graph) => {
        loaded.push(graph);
    };
    const assign = (asset: Asset) => assignAnimGraph(anim, asset.id, () => undefined);
    const finish = (asset: Asset) => {
        asset.data = { layers: [], parameters: {} };
        asset.resource = { name: asset.name };
        asset.fire('load', asset);
    };
    return { a, b, anim, assign, finish, loaded, registry };
}

function createTarget(asset: Asset) {
    const systems = new EventHandler();
    const app = {
        systems,
        assets: { get: () => asset, load: () => undefined },
        _entityIndex: {}
    } as unknown as ConstructorParameters<typeof AnimComponentSystem>[0];
    Object.assign(systems, { anim: new AnimComponentSystem(app) });
    const entity = new Entity('target', app);
    return entity;
}

describe('Anim graph loading', () => {
    for (const deferred of [false, true]) {
        it(
            'detaches an edited graph when destroying the entity after ' + (deferred ? 'async' : 'sync') + ' load',
            () => {
                const asset = new Asset('Graph', 'animstategraph');
                const data = { layers: [], parameters: {} };
                asset.data = data;
                const entity = createTarget(asset);
                if (!deferred) asset.resource = new AnimStateGraph(data);
                addViewportAnim(entity, { stateGraphAsset: asset.id }, () => undefined);
                if (deferred) {
                    asset.resource = new AnimStateGraph(data);
                    asset.fire('load', asset);
                }
                const anim = entity.anim!;
                let changes = 0;
                anim.loadStateGraph = () => {
                    changes++;
                };
                asset.fire('change', asset, 'data');
                expect(changes).to.equal(1);
                entity.destroy();
                asset.fire('change', asset, 'data');
                expect(changes).to.equal(1);
                expect(asset.hasEvent('change')).to.equal(false);
            }
        );
    }

    for (const deferred of [false, true]) {
        it('applies layer masks after ' + (deferred ? 'asynchronous' : 'synchronous') + ' graph assignment', () => {
            const asset = new Asset('Graph', 'animstategraph');
            const graph = new AnimStateGraph({
                layers: ['Base', 'Upper'].map((name) => ({
                    name,
                    states: [{ name: 'START' }],
                    transitions: [],
                    weight: 1
                })),
                parameters: {}
            });
            const entity = createTarget(asset);
            if (!deferred) asset.resource = graph;
            const masks = { 1: { mask: { 'Upper%20Arm': { children: true } } } };
            addViewportAnim(entity, { stateGraphAsset: asset.id, masks }, () => undefined);
            if (deferred) {
                expect(entity.anim!.layers).to.be.empty;
                asset.resource = graph;
                asset.fire('load', asset);
            }
            expect(entity.anim!.layers[0].mask).to.equal(null);
            expect(entity.anim!.layers[1].mask).to.deep.equal({ 'Upper Arm': { children: true } });
            expect(masks[1].mask).to.have.key('Upper%20Arm');
        });
    }

    it('keeps the other entity subscribed when a shared graph loses one user', () => {
        const asset = new Asset('Shared', 'animstategraph');
        const data = { layers: [], parameters: {} };
        asset.data = data;
        asset.resource = new AnimStateGraph(data);
        const first = createTarget(asset);
        const second = createTarget(asset);
        for (const entity of [first, second]) addViewportAnim(entity, { stateGraphAsset: asset.id });
        asset.fire('change', asset, 'data');
        first.destroy();
        let changes = 0;
        second.anim!.loadStateGraph = () => {
            changes++;
        };
        asset.fire('change', asset, 'data');
        expect(changes).to.equal(1);
        second.destroy();
        expect(asset.hasEvent('change')).to.equal(false);
    });

    it('handles each change once when an edited graph is reassigned', () => {
        const { a, anim, assign, finish, loaded } = fixture();
        finish(a);
        assign(a);
        for (let i = 0; i < 3; i++) {
            const before = loaded.length;
            a.fire('change', a, 'data');
            expect(loaded).to.have.length(before + 1);
            detachPreviousGraph(anim, 'stateGraphAsset', a.id, a.id);
            assign(a);
        }
    });

    it('keeps exactly one change listener when assigning the same graph twice', () => {
        const { a, assign, finish, loaded } = fixture();
        finish(a);
        assign(a);
        assign(a);
        expect(loaded).to.have.length(1);
        a.fire('change', a, 'data');
        expect(loaded).to.have.length(2);
    });

    for (const deferred of [false, true]) {
        it(
            'preserves assignments after removing a graph and switching to a ' +
                (deferred ? 'pending' : 'loaded') +
                ' graph',
            () => {
                const { a, b, anim, assign, finish, registry, loaded } = fixture();
                finish(a);
                if (!deferred) finish(b);
                assign(a);
                const assignments = { 'Base:Idle': { asset: 42 } };
                anim.animationAssets = assignments;
                registry.delete(a.id);
                a.fire('remove', a);
                assign(b);
                if (deferred) finish(b);
                expect(anim.stateGraphAsset).to.equal(b.id);
                expect(anim.animationAssets).to.deep.equal(assignments);
                expect(a.hasEvent('change')).to.equal(false);
                registry.set(a.id, a);
                assign(a);
                expect(anim.stateGraphAsset).to.equal(a.id);
                expect(b.hasEvent('change')).to.equal(false);
                const before = loaded.length;
                a.fire('change', a, 'data');
                expect(loaded).to.have.length(before + 1);
            }
        );
    }

    it('allows component removal after deleting the active graph asset', () => {
        const { a, anim, assign, finish, registry } = fixture();
        finish(a);
        assign(a);
        registry.delete(a.id);
        a.fire('remove', a);
        expect(anim.stateGraphAsset).to.equal(null);
        expect(a.hasEvent('change')).to.equal(false);
        expect(() => anim.onBeforeRemove()).not.to.throw();
    });

    it('only responds to the new graph after switching loaded assets', () => {
        const { a, b, anim, assign, finish, loaded } = fixture();
        finish(a);
        finish(b);
        assign(a);
        a.fire('change', a, 'data');
        detachPreviousGraph(anim, 'stateGraphAsset', a.id, b.id);
        assign(b);
        const count = loaded.length;
        expect(a.hasEvent('remove')).to.equal(false);
        a.fire('remove', a);
        a.fire('change', a, 'data');
        expect(loaded).to.have.length(count);
        expect(anim.stateGraphAsset).to.equal(b.id);
        b.fire('change', b, 'data');
        expect(loaded).to.have.length(count + 1);
    });

    it('ignores changes after clearing a previously edited graph', () => {
        const { a, anim, assign, finish, loaded } = fixture();
        finish(a);
        assign(a);
        a.fire('change', a, 'data');
        unsetAnimGraph(anim, 'stateGraphAsset', a.id);
        a.fire('change', a, 'data');
        expect(loaded).to.have.length(2);
        expect(anim.stateGraphAsset).to.equal(null);
    });

    it('ignores a late completion after switching graphs', () => {
        const { a, b, anim, assign, finish, loaded } = fixture();
        assign(a);
        assign(b);
        finish(b);
        finish(a);
        expect(anim.stateGraphAsset).to.equal(b.id);
        expect(loaded).to.deep.equal([b.resource]);
    });
    for (const property of ['stateGraphAsset', undefined]) {
        it('cancels pending loads on removal of ' + (property ?? 'the component'), () => {
            const { a, anim, assign, finish, loaded } = fixture();
            assign(a);
            unsetAnimGraph(anim, property, { stateGraphAsset: a.id });
            expect(a.hasEvent('load')).to.equal(false);
            finish(a);
            expect(loaded).to.be.empty;
        });
    }
    it('restores the original graph listener when switching back during loading', () => {
        const { a, b, anim, assign, finish } = fixture();
        finish(a);
        assign(a);
        detachPreviousGraph(anim, 'stateGraphAsset', a.id, b.id);
        assign(b);
        assign(a);
        finish(b);
        expect(anim.stateGraphAsset).to.equal(a.id);
        expect(a.hasEvent('change')).to.equal(true);
    });
});
