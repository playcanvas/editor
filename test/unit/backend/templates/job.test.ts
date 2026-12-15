import { expect } from 'chai';
import { afterEach, describe, it } from 'mocha';

import type { ApplyJob, TemplateStore } from '../../../../src/backend/templates/job';
import { applyTemplate, updateTemplate } from '../../../../src/backend/templates/job';
import type { Entities, Op } from '../../../../src/backend/templates/types';

import { ent, entities, instanceOf, randomIds, schema } from './helpers';

const template = () => entities(ent('tr', null, ['ta']), ent('ta', 'tr'));

/**
 * A store over one scene with two instances of template 10.
 *
 * @param edit - Changes the scene first.
 * @returns The store, and what it was sent.
 */
const fake = (edit: (s: Entities) => void = () => undefined) => {
    const scene = entities(
        ent('s', null, ['i1-tr', 'i2-tr']),
        ...Object.values(instanceOf('i1', 10, template(), 's')),
        ...Object.values(instanceOf('i2', 10, template(), 's'))
    );
    edit(scene);
    const submits: { collection: string; id: string | undefined; ops: Op[] }[] = [];
    const replies: { name: string; data: Record<string, unknown> }[] = [];
    const store: TemplateStore = {
        schema,
        scenes: async () => [{ id: '1', entities: scene }],
        templates: () => [{ id: '10', data: { entities: template() } }],
        scripts: () => [],
        submit: async (collection, id, ops) => {
            submits.push({ collection, id, ops });
            if (!id) {
                throw new Error('Document does not exist');
            }
        },
        send: (name, data) => replies.push({ name, data: JSON.parse(JSON.stringify(data)) })
    };
    return { store, submits, replies };
};

const job = (extra: Partial<ApplyJob> = {}): ApplyJob => ({
    template_id: 10,
    branch_id: 'b',
    project_id: 7,
    task_type: 'propagate_template_changes',
    entity_id: 'i1-tr',
    job_id: 'j',
    ...extra
});

afterEach(randomIds);

describe('template jobs', () => {
    it('submits each scene’s ops, then the template’s, and replies with the job', async () => {
        const { store, submits, replies } = fake((s) => {
            s['i1-ta'].name = 'A2';
        });
        await applyTemplate(store, job());
        expect(submits.map((s) => [s.collection, s.id])).to.deep.equal([
            ['scenes', '1'],
            ['assets', '10']
        ]);
        expect(submits[0].ops).to.deep.equal([{ p: ['entities', 'i2-ta', 'name'], oi: 'A2', od: 'ta' }]);
        expect(submits[1].ops).to.deep.equal([{ p: ['data', 'entities', 'ta', 'name'], oi: 'A2', od: 'ta' }]);
        expect(replies).to.deep.equal([
            {
                name: 'template.apply',
                data: { status: 'success', msgName: 'template.apply', ...job() }
            }
        ]);
    });

    it('applies the override the job names, echoing it back', async () => {
        const { store, submits, replies } = fake((s) => {
            s['i1-ta'].name = 'A2';
            s['i1-ta'].position = [1, 1, 1];
        });
        await applyTemplate(
            store,
            job({
                task_type: 'propagate_single',
                resource_id: 'i1-ta',
                overrides: [{ path: 'position' }],
                path: 'position'
            })
        );
        expect(submits[0].ops.map((op) => op.p.join('.'))).to.deep.equal(['entities.i2-ta.position']);
        expect(replies[0].data.single_apply).to.deep.equal({ override_path: 'position', src_resource_id: 'i1-ta' });
    });

    it('replies with the error and rejects when the apply fails', async () => {
        const { store, submits, replies } = fake((s) => {
            Object.assign(s, instanceOf('n', 10, template(), 'i1-ta'));
            s['i1-ta'].children.push('n-tr');
        });
        const err = await applyTemplate(store, job()).then(
            () => null,
            (e: Error) => e
        );
        expect(err?.message).to.equal('Cannot apply nested instance of the same template');
        expect(submits).to.deep.equal([]);
        const { stack, ...data } = replies[0].data;
        expect(stack).to.be.an('array');
        expect(data).to.deep.equal({
            status: 'error',
            message: 'Cannot apply nested instance of the same template',
            caughtError: {
                name: 'NormalError',
                message: 'Cannot apply nested instance of the same template',
                known: true
            },
            msgName: 'template.apply',
            ...job()
        });
    });

    it('updates a template from new entities through a stand-in instance', async () => {
        const { store, submits, replies } = fake();
        await updateTemplate(store, {
            branch_id: 'b',
            project_id: 7,
            template_id: 10,
            updated_template_data: {
                entities: entities(ent('ur', null, ['ua']), ent('ua', 'ur', [], { name: 'ta', position: [5, 5, 5] }))
            }
        });
        expect(submits.map((s) => [s.collection, s.id])).to.deep.equal([
            ['scenes', '1'],
            ['assets', '10']
        ]);
        expect(submits[1].ops).to.deep.equal([
            { p: ['data', 'entities', 'ta', 'position'], oi: [5, 5, 5], od: [0, 0, 0] }
        ]);
        expect(Object.keys(replies[0].data)).to.deep.equal([
            'status',
            'msgName',
            'branch_id',
            'project_id',
            'template_id',
            'entity_id'
        ]);
    });
});
