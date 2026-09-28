import type { Ctx, Entities, Entity, IdMap, RootData, SceneDoc, TemplateDoc } from './types';
import { addUnique, descendants, invert, newId, setDefault } from './util';

// the scene id the applied template's own entities go under
export const TEMPLATE_SCENE = 'template';

// the other templates' entities pose as scenes, so instances nested in them are found too
const TEMPLATE_PREFIX = 'template:';

export const templateScene = (id: string) => `${TEMPLATE_PREFIX}${id}`;

/**
 * The template a scene id stands in for.
 *
 * @param id - The scene id.
 * @returns The template asset id, or null for a real scene.
 */
export const sceneTemplate = (id: string) => {
    const m = /^template:(\d+)$/.exec(id);
    return m ? m[1] : null;
};

export const findTemplate = (assets: TemplateDoc[], id: number | string) => assets.find((a) => a.id === id.toString());

const rootData = (): RootData => ({ entities: [], byTemplate: {}, idByTemplate: {} });

/**
 * Every instance of a template across the scenes and the other templates, the template's own
 * entities, and which instance entity stands for which template entity.
 */
export class EntityStore {
    scenes: SceneDoc[];

    templateId: number;

    assets: TemplateDoc[];

    ctx: Ctx;

    byId: Entities = {};

    // several instance entities can map to one template entity
    templateOf: IdMap = {};

    sceneOf: IdMap = {};

    mainRoots: Entity[] = [];

    otherRoots: Entity[] = [];

    roots: Record<string, RootData> = {};

    origMaps: Record<string, IdMap> = {};

    // per other template, entities added or deleted in instances nested in it
    addedIn: Record<string, IdMap> = {};

    deletedIn: Record<string, IdMap> = {};

    nestedIds: IdMap = {};

    template: RootData;

    constructor(scenes: SceneDoc[], templateId: number, assets: TemplateDoc[], ctx: Ctx) {
        this.scenes = scenes;
        this.templateId = templateId;
        this.assets = assets;
        this.ctx = ctx;
    }

    populate() {
        const others = this.assets.filter((a) => a.id !== this.templateId.toString());
        this.scenes = this.scenes.concat(others.map((a) => ({ id: templateScene(a.id), entities: a.data.entities })));

        this.template = rootData();
        Object.values(findTemplate(this.assets, this.templateId).data.entities).forEach((ent) => {
            this.addToMaps(ent, TEMPLATE_SCENE);
            this.addToRoot(this.template, ent, ent.resource_id);
        });

        this.scenes.forEach((scene) => Object.values(scene.entities).forEach((ent) => this.addToMaps(ent, scene.id)));
        this.mainRoots.forEach((r) => this.addMainRoot(r));
        return this;
    }

    addedToInstance(ent: Entity, rootId: string, srcId: string) {
        this.add(ent, this.sceneOf[rootId], this.roots[rootId], this.templateOf[srcId]);
        this.trackInTemplate(ent, rootId, this.addedIn);
    }

    deletedFromInstance(ent: Entity, rootId: string) {
        this.trackInTemplate(ent, rootId, this.deletedIn);
        this.remove(ent, this.roots[rootId]);
    }

    addedToTemplate(ent: Entity) {
        this.add(ent, TEMPLATE_SCENE, this.template, ent.resource_id);
    }

    deletedFromTemplate(ent: Entity) {
        this.remove(ent, this.template);
    }

    inTemplate(id: string) {
        return this.template.byTemplate[id];
    }

    // an entity added as an override gets a fresh template id, used if the template gets it
    addToRoot(h: RootData, ent: Entity, templateId: string) {
        const id = ent.resource_id;
        const t = templateId || this.nestedIds[id] || newId();
        addUnique(h.entities, ent);
        h.byTemplate[t] = ent;
        this.templateOf[id] = t;
        h.idByTemplate[t] = id;
    }

    private addMainRoot(r: Entity) {
        const h = rootData();
        this.roots[r.resource_id] = h;

        // entities deleted as overrides are in the map but not under the root
        Object.assign(this.templateOf, r.template_ent_ids);

        descendants(r, this.byId).list.forEach((ent) => {
            this.addToRoot(h, ent, r.template_ent_ids[ent.resource_id]);
            const nested = this.idsFromNested(ent);
            Object.assign(this.nestedIds, nested);
            Object.assign(h.idByTemplate, invert(nested));
        });
    }

    // the maps keep deleted entities, so a deletion can be reverted
    private removeFromRoot(h: RootData, ent: Entity) {
        const id = ent.resource_id;
        h.entities = h.entities.filter((e) => e.resource_id !== id);
        delete h.byTemplate[this.templateOf[id]];
    }

    private addToMaps(ent: Entity, sceneId: string) {
        const id = ent.resource_id;
        this.byId[id] = ent;
        this.sceneOf[id] = sceneId;
        if (ent.template_id && sceneId !== TEMPLATE_SCENE) {
            this.origMaps[id] ??= { ...ent.template_ent_ids };
            (ent.template_id === this.templateId ? this.mainRoots : this.otherRoots).push(ent);
        }
    }

    private removeFromMaps(ent: Entity) {
        const id = ent.resource_id;
        delete this.byId[id];
        delete this.sceneOf[id];
        delete this.origMaps[id];
        this.otherRoots = this.otherRoots.filter((e) => e.resource_id !== id);
    }

    private add(ent: Entity, sceneId: string, h: RootData, templateId: string) {
        this.addToMaps(ent, sceneId);
        this.addToRoot(h, ent, templateId);
    }

    private remove(ent: Entity, h: RootData) {
        this.removeFromRoot(h, ent);
        this.removeFromMaps(ent);
    }

    private trackInTemplate(ent: Entity, rootId: string, into: Record<string, IdMap>) {
        const t = sceneTemplate(this.sceneOf[rootId]);
        if (t) {
            setDefault(into, t, {})[ent.resource_id] = rootId;
        }
    }

    /**
     * Template ids an instance of another template nested in this one already has, so entities
     * deleted, reverted and applied again keep their ids.
     *
     * @param ent - An entity of an instance.
     * @returns Nested instance entity id to template entity id.
     */
    private idsFromNested(ent: Entity) {
        const res: IdMap = {};
        if (!ent.template_id || ent.template_id === this.templateId) {
            return res;
        }
        const map = ent.template_ent_ids || {};
        const templateEnt = this.byId[this.templateOf[ent.resource_id]];
        const inv = invert((templateEnt && templateEnt.template_ent_ids) || {});
        Object.keys(map).forEach((id) => {
            const t = inv[map[id]];
            if (t) {
                res[id] = t;
            }
        });
        return res;
    }
}
