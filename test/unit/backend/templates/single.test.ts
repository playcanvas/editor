import { expect } from 'chai';
import { describe, it } from 'mocha';

import { filterConflicts, filterEntities } from '../../../../src/backend/templates/single';
import type { EntityStore } from '../../../../src/backend/templates/store';
import type { Conflict, Found, RootData } from '../../../../src/backend/templates/types';

import { ent } from './helpers';

const rootData = (list = [ent('r', null)]): RootData => ({ entities: list, byTemplate: {}, idByTemplate: {} });

const found = (extra: Partial<Found>): Found => ({
    conflicts: [],
    added: [],
    deleted: [],
    deletedTemplate: {},
    ...extra
});

const store = { templateOf: { moved: 't-moved' } } as unknown as EntityStore;

const ids = (list: { resource_id?: string; id?: string }[]) => list.map((e) => e.resource_id ?? e.id);

describe('template apply-override', () => {
    describe('filterEntities', () => {
        it('keeps everything for an apply-all', () => {
            const f = found({ added: [ent('a', null)], deleted: [ent('d', null)] });
            filterEntities(f, undefined, { src: rootData(), dst: rootData() }, store);
            expect(ids(f.added)).to.deep.equal(['a']);
            expect(ids(f.deleted)).to.deep.equal(['d']);
        });

        it('keeps an added entity and what is under it, and no deletions', () => {
            const f = found({
                added: [ent('a', 'r', ['b']), ent('b', 'a'), ent('other', 'r')],
                deleted: [ent('d', null)]
            });
            filterEntities(
                f,
                { override_type: 'override_add_entity', src_resource_id: 'a' },
                { src: rootData(), dst: rootData() },
                store
            );
            expect(ids(f.added)).to.deep.equal(['a', 'b']);
            expect(f.deleted).to.deep.equal([]);
        });

        it('deletes an entity with everything under it in dst, reparented or not', () => {
            const dst = rootData([
                ent('d', 'r', ['kid', 'moved']),
                ent('kid', 'd'),
                ent('moved', 'd'),
                ent('other', 'r')
            ]);
            const f = found({
                added: [ent('a', null)],
                deleted: [dst.entities[0], dst.entities[1], dst.entities[3]],
                deletedTemplate: { d: 't-d', kid: 't-kid', other: 't-other' }
            });
            filterEntities(
                f,
                { override_type: 'override_delete_entity', src_resource_id: 't-d' },
                { src: rootData(), dst },
                store
            );
            expect(f.added).to.deep.equal([]);
            expect(ids(f.deleted)).to.deep.equal(['d', 'kid', 'moved']);
            expect(f.deletedTemplate.moved).to.equal('t-moved');
        });

        it('adds and deletes nothing for any other override', () => {
            const f = found({ added: [ent('a', null)], deleted: [ent('d', null)] });
            filterEntities(f, { override_path: 'name' }, { src: rootData(), dst: rootData() }, store);
            expect(f.added).to.deep.equal([]);
            expect(f.deleted).to.deep.equal([]);
        });
    });

    describe('filterConflicts', () => {
        const map = { s: 'd' };

        it('applies a property by its path on the entity alone', () => {
            const list: Conflict[] = [
                { id: 'd', path: 'name', src: 'a', dst: 'b' },
                { id: 'd', path: 'position', src: [1], dst: [0] },
                { id: 'x', path: 'name', src: 'a', dst: 'b' }
            ];
            expect(filterConflicts(list, { override_path: 'name', src_resource_id: 's' }, map, {})).to.deep.equal([
                list[0]
            ]);
        });

        it('applies a template link with its map', () => {
            const list: Conflict[] = [
                { id: 'd', path: 'template_id', src: 1 },
                { id: 'd', path: 'template_ent_ids', src: {} },
                { id: 'd', path: 'name', src: 'a' }
            ];
            const res = filterConflicts(
                list,
                { override_type: 'x', override_path: 'template_id', src_resource_id: 's' },
                map,
                {}
            );
            expect(res).to.deep.equal(list.slice(0, 2));
        });

        it('moves a reparented entity between its old and new parents’ children', () => {
            const list: Conflict[] = [
                { id: 'd', path: 'parent', src: 'new', dst: 'old' },
                { id: 'old', path: 'children', src: [], dst: ['d', 'o'] },
                { id: 'new', path: 'children', src: ['d', 'n'], dst: ['n', 'm'] },
                { id: 'd', path: 'name', src: 'a' }
            ];
            const res = filterConflicts(
                list,
                { override_type: 'override_reparent_entity', src_resource_id: 's' },
                map,
                {}
            );
            expect(res.map((c) => [c.id, c.src])).to.deep.equal([
                ['d', 'new'],
                ['old', ['o']],
                ['new', ['d', 'n', 'm']]
            ]);
        });

        it('reorders children or scripts in src’s order, keeping dst’s own', () => {
            const list: Conflict[] = [
                { id: 'd', path: 'children', src: ['b', 'a'], dst: ['a', 'own', 'b'] },
                { id: 'd', path: 'components.script.order', src: ['y', 'x'], dst: ['x', 'y'] }
            ];
            expect(
                filterConflicts(list, { override_type: 'override_reorder_children', src_resource_id: 's' }, map, {})[0]
                    .src
            ).to.deep.equal(['b', 'own', 'a']);
            expect(
                filterConflicts(list, { override_type: 'override_reorder_scripts', src_resource_id: 's' }, map, {})[0]
                    .src
            ).to.deep.equal(['y', 'x']);
            expect(
                filterConflicts([], { override_type: 'override_reorder_children', src_resource_id: 's' }, map, {})
            ).to.deep.equal([]);
        });

        it('adds an entity with what is under it and inserts it into its parent', () => {
            const added = ent('d', 'p', []);
            const list: Conflict[] = [
                { id: 'd', kind: 'add', src: added },
                { id: 'kid', kind: 'add', src: ent('kid', 'd') },
                { id: 'd', path: 'children', src: ['kid', 'stranger'], dst: [] },
                { id: 'p', path: 'children', src: ['d', 'x'], dst: ['x'] },
                { id: 'p', path: 'name', src: 'a' }
            ];
            const res = filterConflicts(list, { override_type: 'override_add_entity', src_resource_id: 's' }, map, {});
            expect(res.map((c) => c.kind ?? `${c.id}.${c.path}`)).to.deep.equal([
                'add',
                'add',
                'd.children',
                'p.children'
            ]);
            expect(res[2].src).to.deep.equal(['kid']);
            expect(res[3].src).to.deep.equal(['d', 'x']);
        });

        it('deletes the entity whose template id the override names and takes it out of its parent', () => {
            const list: Conflict[] = [
                { id: 'gone', kind: 'delete', dst: ent('gone', 'p') },
                { id: 'p', path: 'children', src: [], dst: ['gone', 'x'] }
            ];
            const res = filterConflicts(
                list,
                { override_type: 'override_delete_entity', src_resource_id: 't-gone' },
                map,
                { gone: 't-gone' }
            );
            expect(res.map((c) => c.kind ?? c.path)).to.deep.equal(['delete', 'children']);
            expect(res[1].src).to.deep.equal(['x']);
        });

        it('adds or removes a script with its place in the script order', () => {
            const list = (): Conflict[] => [
                { id: 'd', path: 'components.script.order', src: ['a', 'new'], dst: ['a', 'old'] },
                { id: 'd', path: 'components.script.scripts.new', src: {}, missingDst: true },
                { id: 'd', path: 'components.script.scripts.old', dst: {}, missingSrc: true }
            ];
            const add = filterConflicts(
                list(),
                {
                    override_type: 'override_add_script',
                    override_path: 'components.script.scripts.new',
                    src_resource_id: 's'
                },
                map,
                {}
            );
            expect(add.map((c) => c.path)).to.deep.equal(['components.script.order', 'components.script.scripts.new']);
            expect(add[0].src).to.deep.equal(['a', 'new', 'old']);

            const rm = filterConflicts(
                list(),
                {
                    override_type: 'override_delete_script',
                    override_path: 'components.script.scripts.old',
                    src_resource_id: 's'
                },
                map,
                {}
            );
            expect(rm[0].src).to.deep.equal(['a']);
        });

        it('applies nothing for an override type it doesn’t know', () => {
            expect(
                filterConflicts([{ id: 'd', path: 'name' }], { override_type: 'nope', src_resource_id: 's' }, map, {})
            ).to.deep.equal([]);
        });
    });
});
