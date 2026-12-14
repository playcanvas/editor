import type { Schema } from '../../editor-api/schema';

import { propagate } from './apply';
import { findTemplate, sceneTemplate } from './store';
import type { Conflict, Entities, Op, SceneDoc, ScriptAttrs, ScriptDoc, SingleApply, TemplateDoc } from './types';
import { standIn } from './update';
import { clone, toOps } from './util';

const REPLY = 'template.apply';

/**
 * The documents the template jobs read and change, and the messenger they report on.
 */
export type TemplateStore = {
    schema: Schema;
    scenes: () => Promise<SceneDoc[]>;
    templates: () => TemplateDoc[];
    scripts: () => ScriptDoc[];
    /**
     * Submits at `v`, the version the ops were made from, when given.
     */
    submit: (collection: 'scenes' | 'assets', id: string | undefined, ops: Op[], v?: number) => Promise<void>;
    send: (name: string, data: unknown) => void;
};

/**
 * A page's template apply, as the job gets it. Replies echo it back.
 */
export type ApplyJob = {
    template_id: number;
    branch_id: string;
    project_id: number;
    task_type: 'propagate_template_changes' | 'propagate_single';
    entity_id: string;
    job_id: string;
    resource_id?: string;
    overrides?: { type?: string; path?: string }[];
    path?: string;
    single_apply?: SingleApply;
};

/**
 * A template update from a reimport.
 */
export type UpdateJob = {
    branch_id: string;
    project_id: number;
    template_id: number;
    updated_template_data?: { entities: Entities } | null;
    entity_id?: string;
};

const scriptAttrs = (docs: ScriptDoc[]) => {
    const res: ScriptAttrs = {};
    docs.forEach((doc) => {
        const scripts = (doc.data || {}).scripts || {};
        Object.keys(scripts).forEach((name) => {
            res[name] = scripts[name].attributes;
        });
    });
    return res;
};

/**
 * Applies the job's instance to its template and every other instance, then submits the ops:
 * each scene's, then the template's.
 *
 * @param store - The documents.
 * @param job - The job, changed in place as hosted does.
 */
const apply = async (store: TemplateStore, job: ApplyJob & UpdateJob) => {
    const templates = clone(store.templates());
    const scenes = clone(await store.scenes());
    const ctx = { schema: store.schema, attrs: scriptAttrs(clone(store.scripts())) };
    const versions = new Map(scenes.map((s) => [s.id, s.v]));

    if (job.updated_template_data) {
        const orig = findTemplate(templates, job.template_id);
        const h = standIn(orig.data.entities, job.updated_template_data.entities, job.template_id, ctx);
        scenes.push(h.scene);
        job.entity_id = h.rootId;
    }

    const res = propagate(job.template_id, job.entity_id, scenes, templates, ctx, job.single_apply);
    job.updated_template_data = null;
    const template = findTemplate(templates, job.template_id).id;

    const submit = (id: string, list: Conflict[]) => {
        const t = sceneTemplate(id);
        return t
            ? store.submit('assets', t, toOps(list, ['data']))
            : store.submit('scenes', versions.has(id) ? id : undefined, toOps(list, []), versions.get(id));
    };
    await Promise.all(Object.keys(res.byScene).map((id) => submit(id, res.byScene[id])));
    await store.submit('assets', template, toOps(res.template, ['data']));
};

/**
 * Runs a job and reports on `template.apply` either way, as hosted does.
 *
 * @param store - The documents.
 * @param job - The job.
 */
const run = async (store: TemplateStore, job: ApplyJob & UpdateJob) => {
    const err = await apply(store, job).then(
        () => null,
        (e: Error) => e
    );
    const reply: Record<string, unknown> = { status: err ? 'error' : 'success' };
    if (err) {
        Object.assign(reply, { message: err.message, stack: (err.stack ?? '').split('\n'), caughtError: err });
    }
    Object.assign(reply, { msgName: REPLY }, job);
    delete reply.updated_template_data;
    store.send(REPLY, reply);
    if (err) {
        throw err;
    }
};

/**
 * Applies a page's instance to its template and its other instances: all of its overrides, or
 * the one an apply-override names.
 *
 * @param store - The documents.
 * @param job - The job.
 * @returns Settles once replied, rejecting if the apply failed.
 */
export const applyTemplate = (store: TemplateStore, job: ApplyJob) => {
    if (job.task_type === 'propagate_single') {
        const o = job.overrides[0];
        job.single_apply = { override_type: o.type, override_path: o.path, src_resource_id: job.resource_id };
    }
    return run(store, job as ApplyJob & UpdateJob);
};

/**
 * Updates a template and every instance of it to new entities, as a reimport does; instances
 * keep their overrides.
 *
 * @param store - The documents.
 * @param job - The job.
 * @returns Settles once replied, rejecting if the update failed.
 */
export const updateTemplate = (store: TemplateStore, job: UpdateJob) => run(store, job as ApplyJob & UpdateJob);
