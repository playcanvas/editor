import { expect } from 'chai';
import { afterEach, describe, it } from 'mocha';

import { findConflicts, instantiate, overridesOf, prepare, remapRefs } from '../../../../src/backend/templates/diff';
import type { Conflict, Entity, IdMap, RootData } from '../../../../src/backend/templates/types';

import { countIds, ctx, ent, randomIds } from './helpers';

const side = (list: Entity[], templateOf: IdMap): RootData => {
    const h: RootData = { entities: list, byTemplate: {}, idByTemplate: {} };
    list.forEach((e) => {
        const t = templateOf[e.resource_id];
        if (t) {
            h.byTemplate[t] = e;
            h.idByTemplate[t] = e.resource_id;
        }
    });
    return h;
};

// a src and a dst entity standing for template entity `t`; their ids always differ, which
// `prepare` drops, so those conflicts are left out
const pair = (src: Partial<Entity>, dst: Partial<Entity>) => {
    const templateOf = { s: 't', d: 't' };
    const sides = {
        src: side([ent('s', null, [], { name: 'n', ...src })], templateOf),
        dst: side([ent('d', null, [], { name: 'n', ...dst })], templateOf)
    };
    return findConflicts(sides, { templateOf, ctx: ctx() }, true).conflicts.filter((c) => c.path !== 'resource_id');
};

const summary = (list: Conflict[]) => list.map(({ id, path, src, dst }) => ({ id, path, src, dst }));

afterEach(randomIds);

describe('template diff', () => {
    describe('findConflicts', () => {
        it('names dst’s entity in conflicts when dst goes first, src’s otherwise', () => {
            const templateOf = { s: 't', d: 't' };
            const sides = {
                src: side([ent('s', null, [], { name: 'A' })], templateOf),
                dst: side([ent('d', null, [], { name: 'B' })], templateOf)
            };
            const ids = { templateOf, ctx: ctx() };
            expect(findConflicts(sides, ids, true).conflicts.map((c) => [c.id, c.path])).to.deep.equal([
                ['d', 'name'],
                ['d', 'resource_id']
            ]);
            expect(findConflicts(sides, ids, false).conflicts.map((c) => c.id)).to.deep.equal(['s', 's']);
        });

        it('reports entities only src has as added, only dst has as deleted with their template ids', () => {
            const templateOf = { s: 't1', d: 't2', loose: undefined };
            const res = findConflicts(
                { src: side([ent('s', null), ent('loose', 's')], templateOf), dst: side([ent('d', null)], templateOf) },
                { templateOf, ctx: ctx() },
                true
            );
            expect(res.added.map((e) => e.resource_id)).to.deep.equal(['s', 'loose']);
            expect(res.deleted.map((e) => e.resource_id)).to.deep.equal(['d']);
            expect(res.deletedTemplate).to.deep.equal({ d: 't2' });
        });

        it('only matches the entity a side maps a shared template id to, and handles each template id once', () => {
            const templateOf = { s: 't', s2: 't', d: 't' };
            const src = side([ent('s', null, [], { name: 'n' }), ent('s2', null)], templateOf);
            src.idByTemplate.t = 's';
            src.byTemplate.t = src.entities[0];
            const res = findConflicts(
                { src, dst: side([ent('d', null, [], { name: 'n' })], templateOf) },
                { templateOf, ctx: ctx() },
                true
            );
            expect(res.conflicts.map((c) => c.path)).to.deep.equal(['resource_id']);
            expect(res.added.map((e) => e.resource_id)).to.deep.equal(['s2']);
        });
    });

    describe('comparing entities', () => {
        it('stops at equal nodes and recurses into maps', () => {
            const res = pair(
                { components: { light: { enabled: true, intensity: 2 } } },
                { components: { light: { enabled: true, intensity: 1 } } }
            );
            expect(summary(res)).to.deep.equal([{ id: 'd', path: 'components.light.intensity', src: 2, dst: 1 }]);
        });

        it('compares whole the fields the schema marks so, and the template map', () => {
            const res = pair(
                { position: [1, 0, 0], template_ent_ids: { a: 'x' } },
                { position: [0, 0, 0], template_ent_ids: { a: 'y' } }
            );
            expect(res.map((c) => c.path)).to.deep.equal(['position', 'template_ent_ids']);
        });

        it('flags a side a value is missing from', () => {
            const res = pair({ components: { light: { enabled: true } } }, {});
            expect(res).to.have.length(1);
            expect(res[0]).to.include({ path: 'components.light', missingDst: true });
            expect(res[0].missingSrc).to.equal(undefined);
        });

        it('compares a json array attribute element by element, remembering both arrays', () => {
            const list = (n: number[]) => ({
                script: { scripts: { cfg: { attributes: { list: n.map((v) => ({ n: v })) } } } }
            });
            const res = pair({ components: list([1, 2, 3]) }, { components: list([1, 5]) });
            expect(res.map((c) => c.path)).to.deep.equal([
                'components.script.scripts.cfg.attributes.list.1.n',
                'components.script.scripts.cfg.attributes.list.2'
            ]);
            expect(res[1].missingDst).to.equal(true);
            expect(res[1].full).to.deep.equal({ src: [{ n: 1 }, { n: 2 }, { n: 3 }], dst: [{ n: 1 }, { n: 5 }] });
        });

        it('compares a json attribute’s properties, and other attributes whole', () => {
            const attrs = (point: unknown, speed: number) => ({
                script: { scripts: { cfg: { attributes: { point } }, mover: { attributes: { speed } } } }
            });
            const res = pair(
                { components: attrs({ ent: 'a', n: 1 }, 1) },
                { components: attrs({ ent: 'b', n: 1 }, 2) }
            );
            expect(res.map((c) => c.path)).to.deep.equal([
                'components.script.scripts.cfg.attributes.point.ent',
                'components.script.scripts.mover.attributes.speed'
            ]);
        });
    });

    describe('prepare', () => {
        it('remaps parents, children and references into dst’s ids, nulling outside ones', () => {
            const map = { a: 'A', b: 'B' };
            const res = prepare(
                [
                    { id: 'x', path: 'parent', src: 'a' },
                    { id: 'x', path: 'children', src: ['a', 'out'], dst: [] },
                    { id: 'x', path: 'components.render.rootBone', src: 'out', dst: 'B' },
                    { id: 'x', path: 'components.button', src: { imageEntity: 'b' }, dst: { imageEntity: 'A' } }
                ],
                [],
                map,
                'root',
                ctx(),
                false
            );
            expect(summary(res)).to.deep.equal([
                { id: 'x', path: 'parent', src: 'A', dst: undefined },
                { id: 'x', path: 'children', src: ['A', null], dst: [] },
                { id: 'x', path: 'components.render.rootBone', src: null, dst: 'B' },
                { id: 'x', path: 'components.button', src: { imageEntity: 'B' }, dst: { imageEntity: 'A' } }
            ]);
            expect(res[1].serialize).to.equal(true);
        });

        it('drops a conflict a remap made equal, unless it nulled a reference and nulls are kept', () => {
            const conflict = (): Conflict => ({ id: 'x', path: 'components.render.rootBone', src: 'out', dst: null });
            expect(prepare([conflict()], [], {}, 'root', ctx(), false)).to.deep.equal([]);
            expect(prepare([conflict()], [], {}, 'root', ctx(), true)).to.have.length(1);
        });

        it('ignores where and under which name an instance root sits', () => {
            const paths = ['parent', 'template_id', 'template_ent_ids', 'position', 'rotation', 'name', 'resource_id'];
            const list = paths.map((p): Conflict => ({ id: 'root', path: p, src: 1, dst: 2 }));
            expect(prepare(list, [], {}, 'root', ctx(), false)).to.deep.equal([]);
            expect(
                prepare([{ id: 'other', path: 'name', src: 1, dst: 2 }], [], {}, 'root', ctx(), false)
            ).to.have.length(1);
        });

        it('adds an entity without children, inserting them one by one, before other changes', () => {
            const added = ent('n', 'a', ['c1', 'c2'], { components: { button: { imageEntity: 'a' } } });
            const res = prepare(
                [{ id: 'x', path: 'name', src: 'p', dst: 'q' }],
                [added],
                { a: 'A', c1: 'C1' },
                'root',
                ctx(),
                false
            );
            expect(res.map((c) => c.kind ?? c.path)).to.deep.equal(['add', 'name', 'children']);
            expect(added).to.deep.include({ parent: 'A', children: [] });
            expect(added.components.button.imageEntity).to.equal('A');
            expect(res[2]).to.deep.include({ id: 'n', src: ['C1', null], dst: [] });
        });

        it('gives a nested instance map’s unknown keys fresh ids', () => {
            countIds();
            const res = prepare(
                [{ id: 'x', path: 'template_ent_ids', src: { a: 't', z: 'u' }, dst: {} }],
                [],
                { a: 'A' },
                'root',
                ctx(),
                false
            );
            expect(res[0].src).to.deep.equal({ A: 't', 'id-1': 'u' });
        });
    });

    describe('remapRefs', () => {
        it('rewrites component fields and entity script attributes, json ones too', () => {
            const e = ent('e', 'p', ['c'], {
                components: {
                    render: { rootBone: 'a' },
                    script: {
                        scripts: {
                            mover: { attributes: { target: 'a', targets: ['a', 'b'], speed: 1 } },
                            cfg: { attributes: { point: { ent: 'b', n: 1 }, list: [{ ent: 'a' }, { ent: 'z' }] } }
                        }
                    }
                }
            });
            remapRefs(e, ctx(), { a: 'A', b: 'B', p: 'P', c: 'C' }, false);
            expect(e.components.render.rootBone).to.equal('A');
            expect(e.components.script.scripts.mover.attributes).to.deep.equal({
                target: 'A',
                targets: ['A', 'B'],
                speed: 1
            });
            expect(e.components.script.scripts.cfg.attributes).to.deep.equal({
                point: { ent: 'B', n: 1 },
                list: [{ ent: 'A' }, { ent: null }]
            });
            expect(e).to.deep.include({ parent: 'p', children: ['c'] });

            remapRefs(e, ctx(), { p: 'P', c: 'C' }, true);
            expect(e).to.deep.include({ parent: 'P', children: ['C'] });
        });
    });

    it('instantiates entities under new ids, the root linked to its template', () => {
        countIds();
        const inst = instantiate(
            [ent('r', null, ['a']), ent('a', 'r', [], { components: { render: { rootBone: 'r' } } })],
            ctx(),
            10
        );
        expect(inst.root).to.deep.include({
            resource_id: 'id-1',
            template_id: 10,
            template_ent_ids: { 'id-1': 'r', 'id-2': 'a' }
        });
        expect(inst.entities['id-2']).to.deep.include({ parent: 'id-1' });
        expect(inst.entities['id-2'].components.render.rootBone).to.equal('id-1');
    });

    it('collects an instance’s overrides by template entity', () => {
        // the store maps the template's own entities to themselves
        const templateOf = { tr: 'tr', ta: 'ta', tb: 'tb', i: 'tr', ia: 'ta', inew: 'fresh' };
        const tpl = side([ent('tr', null, ['ta', 'tb']), ent('ta', 'tr'), ent('tb', 'tr')], templateOf);
        const scripted = {
            script: {
                order: ['mover'],
                scripts: { mover: { attributes: {} }, cfg: { attributes: { list: [{ n: 1, ent: null }] } } }
            }
        };
        tpl.entities[1].components = {
            script: {
                order: ['mover'],
                scripts: { mover: { attributes: {} }, cfg: { attributes: { list: [{ n: 2, ent: null }] } } }
            }
        };
        const inst = side(
            [
                ent('i', null, ['ia', 'inew'], { name: 'moved' }),
                ent('ia', 'i', [], {
                    components: {
                        script: {
                            ...scripted.script,
                            scripts: { cfg: scripted.script.scripts.cfg, extra: { attributes: {} } }
                        }
                    }
                }),
                ent('inew', 'i')
            ],
            templateOf
        );
        const res = overridesOf({ templateOf, ctx: ctx(), roots: { i: inst }, template: tpl }, 'i');

        expect(res.paths.tr.all).to.deep.include({ name: 1, children: 1 });
        expect(res.paths.ta.short).to.deep.equal({ 'components.script.scripts.cfg.attributes.list.0': 1 });
        expect(Object.keys(res.addedIds)).to.deep.equal(['inew']);
        expect(Object.keys(res.deletedTemplateIds)).to.deep.equal(['tb']);
        expect(res.addedScripts).to.deep.equal({ extra: 1 });
        expect(res.deletedScripts).to.deep.equal({ mover: 1 });
    });
});
