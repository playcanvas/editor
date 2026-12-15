import { expect } from 'chai';
import { afterEach, describe, it } from 'mocha';

import {
    consistent,
    propagate,
    respectOverrides,
    syncMainRoot,
    syncOtherRoots
} from '../../../../src/backend/templates/apply';
import { EntityStore } from '../../../../src/backend/templates/store';
import type { Conflict, Entities, Overrides, SceneDoc, TemplateDoc } from '../../../../src/backend/templates/types';
import { TemplateError } from '../../../../src/backend/templates/util';

import { ctx, ent, entities, instanceOf, randomIds } from './helpers';

const overrides = (extra: Partial<Overrides> = {}): Overrides => ({
    conflicts: [],
    added: [],
    deleted: [],
    deletedTemplate: {},
    addedIds: {},
    deletedTemplateIds: {},
    addedScripts: {},
    deletedScripts: {},
    paths: {},
    ...extra
});

// template 10: Root > A > B
const template = () => entities(ent('tr', null, ['ta']), ent('ta', 'tr', ['tb']), ent('tb', 'ta'));

const project = (edit: (scene: Entities) => void = () => undefined) => {
    const scene = entities(
        ent('s', null, ['i1-tr', 'i2-tr']),
        ...Object.values(instanceOf('i1', 10, template(), 's')),
        ...Object.values(instanceOf('i2', 10, template(), 's'))
    );
    edit(scene);
    const scenes: SceneDoc[] = [{ id: '1', entities: scene }];
    const assets: TemplateDoc[] = [{ id: '10', data: { entities: template() } }];
    return { scenes, assets };
};

const paths = (list: Conflict[]) => list.map((c) => `${c.id}:${c.kind ?? c.path}`);

afterEach(randomIds);

describe('template apply', () => {
    describe('consistent', () => {
        it('leaves changes that touch no hierarchy alone', () => {
            const list: Conflict[] = [{ id: 'a', path: 'name', src: 'x' }];
            expect(consistent('r', list, [ent('r', null)])).to.equal(list);
        });

        it('rebuilds parents and children from the planned changes', () => {
            const ents = [ent('r', null, ['a', 'b']), ent('a', 'r'), ent('b', 'r')];
            const res = consistent(
                'r',
                [
                    { id: 'a', path: 'children', src: ['b'] },
                    { id: 'a', path: 'name', src: 'x' }
                ],
                ents
            );
            expect(res.map((c) => [c.id, c.path, c.src])).to.deep.equal([
                ['a', 'name', 'x'],
                ['r', 'children', ['a']],
                ['a', 'children', ['b']],
                ['b', 'parent', 'a']
            ]);
        });

        it('moves entities no longer under the root back under it, subtrees kept', () => {
            const ents = [ent('r', null, []), ent('lost', 'gone', ['kid']), ent('kid', 'lost')];
            const res = consistent('r', [{ id: 'x', kind: 'delete' }], ents);
            expect(res.map((c) => [c.id, c.path, c.src])).to.deep.equal([
                ['r', 'children', ['lost']],
                ['lost', 'parent', 'r'],
                ['x', undefined, undefined]
            ]);
        });

        it('sets an added entity’s parent in place rather than changing it', () => {
            const added = ent('n', null);
            const ents = [ent('r', null, []), added];
            const res = consistent(
                'r',
                [
                    { id: 'n', kind: 'add', src: added },
                    { id: 'r', path: 'children', src: ['n'] }
                ],
                ents
            );
            expect(added.parent).to.equal('r');
            expect(res.map((c) => c.kind ?? c.path)).to.deep.equal(['add', 'children']);
        });
    });

    it('keeps an instance’s own added children and deleted scripts in a list change', () => {
        const kids = respectOverrides(
            { path: 'children', src: ['a', null], dst: ['own', 'a'] },
            overrides({ addedIds: { own: ent('own', 'x') } }),
            true
        );
        expect(kids.src).to.deep.equal(['own', 'a']);
        const order = respectOverrides(
            { path: 'components.script.order', src: ['x', 'gone'], dst: ['mine', 'x'] },
            overrides({ addedScripts: { mine: 1 }, deletedScripts: { gone: 1 } }),
            false
        );
        expect(order.src).to.deep.equal(['mine', 'x']);
    });

    describe('propagate', () => {
        it('applies an instance to the template and the other instances, keeping their overrides', () => {
            const { scenes, assets } = project((s) => {
                s['i1-ta'].name = 'A2';
                s['i1-tb'].position = [1, 2, 3];
                s['i2-tb'].position = [9, 9, 9];
            });
            const res = propagate(10, 'i1-tr', scenes, assets, ctx());
            expect(paths(res.template)).to.deep.equal(['ta:name', 'tb:position']);
            expect(paths(res.byScene['1'])).to.deep.equal(['i2-ta:name']);
        });

        it('adds and deletes entities everywhere, and updates the instance maps', () => {
            const { scenes, assets } = project((s) => {
                s.new = ent('new', 'i1-ta');
                s['i1-ta'].children.push('new');
                s['i1-ta'].children = s['i1-ta'].children.filter((c) => c !== 'i1-tb');
                delete s['i1-tb'];
            });
            const res = propagate(10, 'i1-tr', scenes, assets, ctx());
            const [tplAdd] = res.template;
            expect(paths(res.template)).to.deep.equal([`${tplAdd.id}:add`, 'ta:children', 'tb:delete']);

            const [instAdd, ...rest] = res.byScene['1'];
            expect(instAdd).to.deep.include({ kind: 'add' });
            expect((instAdd.src as { parent: string }).parent).to.equal('i2-ta');
            expect(paths(rest)).to.deep.equal([
                'i2-ta:children',
                'i2-tb:delete',
                'i1-tr:template_ent_ids',
                'i2-tr:template_ent_ids'
            ]);
            expect(rest[2].src).to.deep.equal({ 'i1-tr': 'tr', 'i1-ta': 'ta', new: tplAdd.id });
            expect(rest[3].src).to.deep.equal({ 'i2-tr': 'tr', 'i2-ta': 'ta', [instAdd.id]: tplAdd.id });
        });

        it('applies one override alone', () => {
            const { scenes, assets } = project((s) => {
                s['i1-ta'].name = 'A2';
                s['i1-tb'].position = [1, 2, 3];
            });
            const res = propagate(10, 'i1-tr', scenes, assets, ctx(), {
                override_path: 'name',
                src_resource_id: 'i1-ta'
            });
            expect(paths(res.template)).to.deep.equal(['ta:name']);
            expect(paths(res.byScene['1'])).to.deep.equal(['i2-ta:name']);
        });

        it('updates instances nested in other templates', () => {
            const { scenes, assets } = project((s) => {
                s['i1-ta'].name = 'A2';
            });
            const holder = entities(ent('hr', null, ['h-tr']), ...Object.values(instanceOf('h', 10, template(), 'hr')));
            assets.push({ id: '11', data: { entities: holder } });
            const res = propagate(10, 'i1-tr', scenes, assets, ctx());
            expect(paths(res.byScene['template:11'])).to.deep.equal(['h-ta:name']);
        });

        it('refuses an instance holding an instance of its own template', () => {
            const { scenes, assets } = project((s) => {
                Object.assign(s, instanceOf('n', 10, template(), 'i1-ta'));
                s['i1-ta'].children.push('n-tr');
            });
            expect(() => propagate(10, 'i1-tr', scenes, assets, ctx())).to.throw(
                TemplateError,
                'Cannot apply nested instance of the same template'
            );
        });
    });

    describe('syncing instance maps', () => {
        it('drops entries the template no longer has and keeps one entity per template entity', () => {
            const { scenes, assets } = project((s) => {
                s['i1-tr'].template_ent_ids.stale = 'nope';
                s['i1-tr'].template_ent_ids.twin = 'ta';
            });
            const store = new EntityStore(scenes, 10, assets, ctx()).populate();
            const root = store.byId['i1-tr'];
            syncMainRoot(store, root);
            expect(root.template_ent_ids).to.deep.equal({ 'i1-tr': 'tr', 'i1-ta': 'ta', 'i1-tb': 'tb', twin: 'ta' });
        });

        it('drops entries of entities deleted from a nested instance from the holder’s other instances', () => {
            const holder = entities(ent('hr', null, ['h-tr']), ...Object.values(instanceOf('h', 10, template(), 'hr')));
            const scene = entities(ent('s', null, ['o-hr']), ...Object.values(instanceOf('o', 11, holder, 's')));
            const store = new EntityStore(
                [{ id: '1', entities: scene }],
                10,
                [
                    { id: '10', data: { entities: template() } },
                    { id: '11', data: { entities: holder } }
                ],
                ctx()
            ).populate();
            store.deletedFromInstance(store.byId['h-tb'], 'h-tr');
            syncOtherRoots(store);
            expect(Object.values(store.byId['o-hr'].template_ent_ids)).to.not.include('h-tb');
        });
    });
});
