/* global TimelineCore, document */
// The script attribute parser resolves the JSDoc Asset type through this import.
// eslint-disable-next-line @typescript-eslint/no-unused-vars
import { Script, Asset } from 'playcanvas';

// A track can disable every Timeline below its target. Follow those incoming
// dependencies before sampling, including when a hierarchy moves during playback.
const controllers = new WeakMap();

function createsCycle(owner, targets) {
    const pending = [owner];
    const visited = new Set();
    while (pending.length) {
        for (let node = pending.pop(); node && !visited.has(node); node = node.parent) {
            if (targets.has(node)) return true;
            visited.add(node);
            const sources = controllers.get(node);
            if (sources) pending.push(...sources);
        }
    }
    return false;
}

export class TimelineGroup extends Script {
    static scriptName = 'timelineGroup';

    /**
     * @attribute
     * @type {Asset}
     * @resource json
     */
    timeline;

    initialize() {
        let document;
        try {
            document = TimelineCore.parseDocument(this.timeline?.resource);
            if (!document.instances.length) return;
        } catch (error) {
            this.enabled = false;
            console.error('Timeline initialization failed', this.entity.name, error);
            return;
        }
        this.documents = document.instances;
        this.instances = [];
        this.clock = new TimelineCore.Clock(undefined, document.endTick, document.startTick, document);
        const validate = () => {
            if (this.targets && createsCycle(this.entity, this.targets)) {
                this.fail(Error('Circular Timeline target'));
            }
        };
        const insert = this.entity.on('insert', validate);
        const reparent = this.entity.on('inserthierarchy', validate);
        this.on('disable', this.stop, this);
        this.on('enable', this.play, this);
        this.on('destroy', this.stop, this);
        this.on('destroy', () => {
            insert.off();
            reparent.off();
            this.documents = [];
            this.clock = null;
        });
        this.hasSound = this.documents.some((doc) => doc.keys.some((key) => key.sound));
        this.play();
    }

    fail(error) {
        this.stop();
        console.error('Timeline playback failed. Check playback assets and retry play()', this.entity.name, error);
    }

    update() {
        if (!this.clock?.playing) return;
        try {
            const previous = this.clock.tick;
            const cycle = this.clock.cycle;
            this.clock.update();
            if (this.waitingForAudio && this.clock.playing && this.audioReady()) {
                this.waitingForAudio = false;
                this.player.play(true);
            }
            if (this.clock.tick !== previous || this.clock.cycle !== cycle) this.player.sample();
        } catch (error) {
            this.fail(error);
        }
    }

    command(action, tick) {
        if (!this.clock || !this.enabled || this.stopping) return;
        try {
            if (!this.player) {
                const tracks = this.documents.flatMap((doc) => {
                    const entity = this.app.root.findByGuid(doc.targetGuid);
                    if (entity) return [{ entity, doc }];
                    if (doc.keys.some((key) => key.sound)) throw Error('Missing Sound target: ' + doc.targetGuid);
                    if (doc.keys.some((key) => key.anim)) throw Error('Missing Anim target: ' + doc.targetGuid);
                    return [];
                });
                const targets = new Set(tracks.map(({ entity }) => entity));
                if (createsCycle(this.entity, targets)) throw Error('Circular Timeline target');
                this.targets = targets;
                for (const target of targets) {
                    if (!controllers.has(target)) controllers.set(target, new Set());
                    controllers.get(target).add(this.entity);
                }
                this.instances = tracks.flatMap(({ entity, doc }) => {
                    // A saved Euler branch is only valid for the pose it came from.
                    // Preserve a newer scene rotation on stop and outside the keyed interval.
                    const base = doc.rotationBase;
                    if (base) {
                        const current = entity.getLocalRotation();
                        const authored = current.clone().setFromEulerAngles(base.x, base.y, base.z);
                        if (Math.abs(current.dot(authored)) > 1 - 1e-10) {
                            return TimelineCore.bindChannels(entity, doc, base);
                        }
                    }
                    return TimelineCore.bindChannels(entity, doc);
                });
                this.player = TimelineCore.playback(
                    tracks,
                    this.instances,
                    this.clock,
                    () => this.stop(),
                    () => undefined,
                    (error) => this.fail(error),
                    undefined,
                    () => {
                        this.waitingForAudio = true;
                    }
                );
            }
            this.player[action](tick);
            this.player.sample();
        } catch (error) {
            this.fail(error);
        }
    }

    audioReady() {
        const manager = this.app.soundManager;
        return !document.hidden && !manager.suspended && manager.context?.state === 'running';
    }

    play() {
        // PlayCanvas unlocks the context on user input. Keep visuals running in the meantime.
        this.waitingForAudio = this.hasSound && !this.audioReady();
        this.command('play', !this.waitingForAudio);
    }

    pause() {
        this.waitingForAudio = false;
        this.command('pause');
    }

    seek(tick) {
        this.waitingForAudio = false;
        this.command('seek', tick);
    }

    stop() {
        if (this.stopping) return;
        this.waitingForAudio = false;
        this.clock?.stop();
        const player = this.player;
        this.player = null;
        this.stopping = true;
        try {
            player?.stop();
        } finally {
            for (const target of this.targets ?? []) controllers.get(target)?.delete(this.entity);
            this.targets = null;
            this.instances = [];
            this.stopping = false;
        }
    }
}
