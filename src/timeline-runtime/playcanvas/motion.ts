import type { Asset, AnimStateGraph, AnimTrack, Entity, GraphNode } from 'playcanvas';

import { properties, motionKeys, motionAt, sourceTime } from '../core/timeline.ts';
import type { PositionTimeline, Motion } from '../core/timeline.ts';

import type { Target } from './binding.ts';
import { load } from './load.ts';

// Keep the last sampled pose separate from the scene baseline. An external
// write to one vector must survive release without retaining other preview values.
function pose(node: GraphNode) {
    const p = node.getLocalPosition().clone();
    const q = node.getLocalRotation().clone();
    const s = node.getLocalScale().clone();
    const lastP = p.clone(),
        lastQ = q.clone(),
        lastS = s.clone();
    return {
        remember() {
            lastP.copy(node.getLocalPosition());
            lastQ.copy(node.getLocalRotation());
            lastS.copy(node.getLocalScale());
        },
        changed: () =>
            !lastP.equals(node.getLocalPosition()) ||
            !lastQ.equals(node.getLocalRotation()) ||
            !lastS.equals(node.getLocalScale()),
        restore() {
            if (lastP.equals(node.getLocalPosition())) node.setLocalPosition(p);
            if (lastQ.equals(node.getLocalRotation())) node.setLocalRotation(q);
            if (lastS.equals(node.getLocalScale())) node.setLocalScale(s);
        }
    };
}

// Engine 2.24 rebuilds the live graph on asset changes but clears its asset ID.
// The Editor supplies the authored reference. Launcher uses the component ID.
function graphAsset(entity: Entity, graphId = entity.anim?.stateGraphAsset) {
    const anim = entity.anim;
    if (!anim || !graphId || (anim.stateGraphAsset && anim.stateGraphAsset !== graphId)) return;
    return anim.system.app.assets.get(graphId);
}

export function graphLayer(entity: Entity, graphId?: number | null) {
    const asset = graphAsset(entity, graphId);
    if (!asset?.resource || entity.anim?.layers.length !== 1) return;
    // The cached resource can predate the latest edit to START or a state.
    return (entity.anim.stateGraph as AnimStateGraph | null)?.layers[0];
}

function assignments(entity: Entity, doc: PositionTimeline, graphId?: number | null) {
    const anim = entity.anim;
    if (!anim || anim.layers.length !== 1) throw Error('Expected a loaded single-layer Anim graph');
    const app = anim.system.app;
    const graph = graphLayer(entity, graphId);
    if (!graph) throw Error('Missing Anim state graph');
    const layer = anim.baseLayer!;
    const assets = anim.animationAssets as Record<string, { asset: number }>;
    const keys = motionKeys(doc, () => {
        const entries = graph.transitions.filter((t: { from: string }) => t.from === 'START');
        const state = graph.states.find((s: { name: string }) => s.name === entries[0]?.to);
        if (entries.length !== 1 || !state || entries[0].conditions?.length)
            throw Error('Ambiguous default Anim state');
        return {
            layer: layer.name,
            state: state.name,
            clipInTick: 0,
            speed: state.speed ?? 1,
            loop: state.loop ?? true
        };
    });
    return keys.map(({ tick, anim: motion }) => {
        if (motion.layer !== layer.name || !layer.states.includes(motion.state))
            throw Error('Missing Anim state: ' + entity.path + ' / ' + motion.layer + ':' + motion.state);
        const id = assets[motion.layer + ':' + motion.state]?.asset;
        const asset = id && app.assets.get(id);
        if (!asset || asset.type !== 'animation')
            throw Error('Missing animation: ' + entity.path + ' / ' + motion.state);
        return { tick, motion, asset, id };
    });
}

export function resolveMotions(entity: Entity, doc: PositionTimeline, end: number, graphId?: number | null) {
    const keys = assignments(entity, doc, graphId);
    return keys.map(({ tick, motion, asset, id }, i) => {
        if (!asset.resource) throw Error('Missing animation: ' + entity.path + ' / ' + motion.state);
        const track = asset.resource as AnimTrack;
        // Engine 2.24 returns the event array directly despite the AnimEvents declaration.
        const events = Array.isArray(track.events) ? track.events : track.events.events;
        if (!track.curves.length || events.length) throw Error('Expected an event-free AnimTrack: ' + motion.state);
        sourceTime(motion, Math.max(0, Math.min(end, keys[i + 1]?.tick ?? end) - tick - 1), track.duration);
        return { tick, motion, track, id };
    });
}

// A detached, script-free skeleton per motion. The live state graph never receives
// play/seek commands and can resume with its original transition state intact.
function bindRig(
    entity: Entity,
    doc: PositionTimeline,
    end: number,
    claim: (node: GraphNode) => void,
    graphId?: number | null
) {
    const resolved = resolveMotions(entity, doc, end, graphId);
    const anim = entity.anim!;
    const app = anim.system.app;
    const root = anim.rootBone ?? entity;
    if (root !== entity && !root.isDescendantOf(entity)) throw Error('External root bone: ' + root.path);
    const EntityClass = entity.constructor as typeof Entity;
    const original = new Map<GraphNode, ReturnType<typeof pose>>();
    const rigs: Entity[] = [];
    const samplers = new Map<string, (seconds: number) => void>();
    const playing = anim.playing;
    function release() {
        for (const rig of rigs) rig.destroy();
        for (const state of original.values()) state.restore();
        if (entity.anim === anim && !anim.playing) anim.playing = playing;
    }
    function prepare(motion: Motion, track: AnimTrack) {
        if (!samplers.has(motion.state)) {
            const rig = new EntityClass(root.name, app);
            rigs.push(rig);
            const copies = new Map<GraphNode, Entity>([[root, rig]]);
            const writers: (() => void)[] = [];
            const unique = new Set<string>();
            for (const curve of track.curves) {
                for (const path of curve.paths) {
                    const property = path.propertyPath[0];
                    if (
                        path.component !== 'graph' ||
                        path.entityPath.length < 2 ||
                        path.propertyPath.length !== 1 ||
                        !['localPosition', 'localRotation', 'localScale'].includes(property)
                    )
                        throw Error('Unsupported Anim channel');
                    let node: GraphNode = root;
                    for (const name of path.entityPath.slice(1)) {
                        const matches = node.children.filter((child) => child.name === name);
                        if (matches.length !== 1) throw Error('Missing or ambiguous bone: ' + name);
                        const child = matches[0];
                        if (!copies.has(child)) {
                            if (unique.has(name)) throw Error('Duplicate bone name: ' + name);
                            unique.add(name);
                            const copy = new EntityClass(name, app);
                            copies.get(node)!.addChild(copy);
                            copies.set(child, copy);
                        }
                        node = child;
                    }
                    if (!original.has(node)) {
                        claim(node);
                        original.set(node, pose(node));
                    }
                    const copy = copies.get(node)!;
                    if (property === 'localPosition')
                        writers.push(() => node.setLocalPosition(copy.getLocalPosition()));
                    if (property === 'localRotation')
                        writers.push(() => node.setLocalRotation(copy.getLocalRotation()));
                    if (property === 'localScale') writers.push(() => node.setLocalScale(copy.getLocalScale()));
                }
            }
            rig.addComponent('anim', { activate: false });
            const evaluator = rig.anim!;
            evaluator.assignAnimation('Sample', track, undefined, 1, false);
            evaluator.playing = false;
            evaluator.baseLayer!.play('Sample');
            evaluator.baseLayer!.pause();
            samplers.set(motion.state, (seconds) => {
                evaluator.baseLayer!.activeStateCurrentTime = seconds;
                for (const write of writers) write();
            });
        }
        const sample = samplers.get(motion.state)!;
        return (elapsed: number) => sample(sourceTime(motion, elapsed, track.duration));
    }
    try {
        const clips = resolved.map(({ tick, motion, track }) => ({ tick, sample: prepare(motion, track) }));
        anim.playing = false;
        return {
            release,
            seek(tick: number) {
                const { clip, elapsed } = motionAt(clips, tick, end)!;
                for (const state of original.values()) {
                    if (state.changed()) throw Error('External bone edit: ' + entity.path);
                }
                for (const state of original.values()) state.restore();
                try {
                    clip.sample(elapsed);
                } finally {
                    for (const state of original.values()) state.remember();
                }
            }
        };
    } catch (error) {
        release();
        throw error;
    }
}

export type Track = { entity: Target; doc: PositionTimeline; graphId?: number | null };
const owners = new WeakMap<Target, Set<string>>();

// No promises on the loaded path. Abort detaches only this consumer, never
// cancelling a registry request shared with the scene or another Timeline.
export function prepareMotions(rows: Track[], signal: AbortSignal) {
    const missing = new Map<Asset, Entity>();
    for (const { entity: target, doc, graphId } of rows) {
        if (!doc.keys.some((key) => key.anim)) continue;
        const entity = target as Entity;
        const graph = graphAsset(entity, graphId);
        if (!graph) throw Error('Missing Anim state graph: ' + entity.path);
        if (!graph.resource) missing.set(graph, entity);
        else
            for (const { asset } of assignments(entity, doc, graphId)) {
                if (!asset.resource) missing.set(asset, entity);
            }
    }
    if (missing.size)
        return Promise.all(
            [...missing].map(([asset, entity]) => load(asset, entity, signal, entity.anim!.system.app.assets))
        );
}

export function bindMotions(rows: Track[], end: number, leave?: () => void) {
    const rigs: ReturnType<typeof bindRig>[] = [];
    const cleanup: (() => void)[] = [];
    const bones: GraphNode[] = [];
    function claim(target: Target, property: string) {
        const set = owners.get(target) ?? new Set<string>();
        if (set.has(property) || set.has('*') || (property === '*' && set.size))
            throw Error(
                'Timeline conflict: ' + ((target as Entity).path || (target as Entity).name) + ' / ' + property
            );
        owners.set(target, set);
        set.add(property);
        cleanup.push(() => set.delete(property));
    }
    function watch(node: GraphNode) {
        if (!leave) return;
        const handle = node.on('destroy', leave);
        cleanup.push(() => handle.off());
    }
    function release() {
        for (const fn of cleanup.splice(0)) fn();
        for (const rig of rigs.splice(0)) rig.release();
    }
    try {
        for (const { entity, doc, graphId } of rows) {
            for (const property of properties(doc)) claim(entity, property);
            if (!doc.keys.some((key) => key.anim)) continue;
            claim(entity, 'anim');
            if (leave) {
                const target = entity as Entity;
                const assets = new Set(assignments(target, doc, graphId).map(({ asset }) => asset));
                assets.add(graphAsset(target, graphId)!);
                for (const asset of assets) {
                    for (const event of ['remove', 'unload', 'change']) {
                        const handle = asset.on(event, leave);
                        cleanup.push(() => handle.off());
                    }
                }
            }
            rigs.push(
                bindRig(
                    entity as Entity,
                    doc,
                    end,
                    (node) => {
                        claim(node as Entity, '*');
                        bones.push(node);
                        watch(node);
                    },
                    graphId
                )
            );
        }
    } catch (error) {
        release();
        throw error;
    }
    return {
        bones,
        release,
        seek(tick: number) {
            for (const rig of rigs) rig.seek(tick);
        }
    };
}
