import type ShareDB from 'sharedb';

import type { Schema } from '../editor-api/schema';

import { peek } from './store';
import type { ApplyJob, TemplateStore } from './templates/job';
import { applyTemplate, updateTemplate } from './templates/job';
import type { Entities, ScriptDoc, TemplateDoc } from './templates/types';

type Conn = ReturnType<ShareDB['connect']>;

type AssetData = { type?: string; data?: unknown };

/**
 * What the template jobs need from the worker, passed in so node tests can build one.
 */
export type TemplateJobsContext = {
    schema: Schema;
    projectId: number;
    branchId: string;
    /**
     * Every asset document by id, live.
     */
    assets: () => Iterable<[number, AssetData]>;
    /**
     * Every scene id.
     */
    sceneIds: () => number[];
};

/**
 * The `template-apply` and `template-apply-override` pipeline messages' data.
 */
export type TemplateApplyData = {
    jobId: string;
    entityId: string;
    templateId: number;
    templateItemId: number;
    branchId: string;
    resourceId?: string;
    overrides?: { type?: string; path?: string }[];
    path?: string;
};

// the backend's own submit, which the typings leave out
type Submit = (
    agent: unknown,
    collection: string,
    id: string,
    op: unknown,
    options: null,
    cb: (err?: { message?: string }) => void
) => void;

const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v));

let ctx: TemplateJobsContext;

let store: TemplateStore;

const docsOf = <T>(type: string) =>
    [...ctx.assets()].filter(([, d]) => d.type === type).map(([id, d]) => ({ id: `${id}`, data: d.data }) as T);

/**
 * Backs the template jobs with the worker's documents: they read the ShareDB snapshots, submit
 * through the backend as hosted does, and report to every page.
 *
 * @param connection - A backend connection, independent of the pages'.
 * @param send - Broadcasts a messenger message to every connected page.
 * @param context - The schema, the project and the asset documents.
 */
export const initTemplateJobs = (
    connection: Conn,
    send: (name: string, data: unknown) => void,
    context: TemplateJobsContext
) => {
    ctx = context;
    store = {
        schema: context.schema,
        scenes: () =>
            Promise.resolve(
                ctx.sceneIds().map((id) => {
                    const snap = peek('scenes', `${id}`);
                    return { id: `${id}`, entities: (snap?.data as { entities: Entities }).entities, v: snap?.v };
                })
            ),
        templates: () => docsOf<TemplateDoc>('template'),
        scripts: () => docsOf<ScriptDoc>('script'),
        // at a version, ShareDB transforms the ops past page edits made since the job read the scene
        submit: (collection, id, ops, v) =>
            new Promise<void>((resolve, reject) => {
                const agent = connection.agent;
                (agent.backend as unknown as { submit: Submit }).submit(
                    agent,
                    collection,
                    id,
                    clone({ v, op: ops }),
                    null,
                    (err) => {
                        if (err) {
                            reject(new Error(err.message || String(err)));
                        } else {
                            resolve();
                        }
                    }
                );
            }),
        send
    };
};

/**
 * Runs a page's template apply, as hosted queues it: all overrides, or the one an apply-override
 * names. The job replies on `template.apply`; a template that doesn't exist is dropped without a
 * reply, as hosted.
 *
 * @param name - The pipeline message name.
 * @param data - The message data.
 */
export const templateApply = async (name: 'template-apply' | 'template-apply-override', data: TemplateApplyData) => {
    if (![...ctx.assets()].some(([id]) => id === Number(data.templateId))) {
        return;
    }

    const base = { template_id: data.templateItemId, branch_id: data.branchId, project_id: ctx.projectId };
    const job: ApplyJob =
        name === 'template-apply'
            ? { ...base, task_type: 'propagate_template_changes', entity_id: data.entityId, job_id: data.jobId }
            : {
                  ...base,
                  task_type: 'propagate_single',
                  entity_id: data.entityId,
                  resource_id: data.resourceId,
                  overrides: data.overrides,
                  job_id: data.jobId,
                  ...(data.path ? { path: data.path } : {})
              };

    // a failure has been reported on `template.apply`
    await applyTemplate(store, job).catch(() => undefined);
};

/**
 * Updates a template and every instance of it from a reimport; instances keep their overrides.
 *
 * @param templateId - The template asset id.
 * @param templateData - The new template data.
 * @returns Settles once done, rejecting if the update failed.
 */
export const templateUpdate = (templateId: number, templateData: { entities: Record<string, object> }) =>
    updateTemplate(store, {
        branch_id: ctx.branchId,
        project_id: ctx.projectId,
        template_id: templateId,
        updated_template_data: templateData as { entities: Entities }
    });
