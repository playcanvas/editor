import type { EntityObserver } from '@/editor-api';

export function watchOwner(onChange: (enabled: boolean) => void) {
    const api = editor.api.globals;
    const ownerEvents: { unbind(): void }[] = [];
    function dispose() {
        for (const event of ownerEvents.splice(0)) event.unbind();
    }

    // Follow authored flags along the parent chain, independent of preview visibility.
    function bind(id: string): boolean {
        dispose();
        const ancestors = new Set<EntityObserver>();
        const changed = (reparented: boolean) => {
            const next = bind(id);
            if (reparented || next !== enabled) onChange(next);
        };
        let enabled = true;
        for (let current = id; current;) {
            const entity = api.entities.get(current);
            if (!entity || ancestors.has(entity.observer)) {
                enabled = false;
                break;
            }
            ancestors.add(entity.observer);
            if (!entity.get('enabled')) enabled = false;
            ownerEvents.push(
                entity.observer.on('enabled:set', () => changed(false)),
                entity.observer.on('parent:set', () => changed(true))
            );
            current = entity.get('parent');
        }
        return enabled;
    }

    return { bind, dispose };
}

// Delay asset cleanup until entity changes have reached the current scene.
export function trackOwnerAssets() {
    const api = editor.api.globals;
    const removedOwners = new Set<string>();
    function syncAsset(id: string, timeline: number) {
        const scene = api.realtime.scenes.current;
        queueMicrotask(() => {
            if (!scene || scene !== api.realtime.scenes.current) return;
            scene.whenNothingPending(() => {
                if (scene === api.realtime.scenes.current)
                    editor.call('realtime:send', 'fs', { op: 'timeline', ids: [timeline], owner: id });
            });
        });
    }

    return {
        syncAsset,
        remove(id: string, timeline: number) {
            removedOwners.add(id);
            syncAsset(id, timeline);
        },
        restore(id: string, timeline: number) {
            if (removedOwners.delete(id)) syncAsset(id, timeline);
        },
        clear() {
            removedOwners.clear();
        }
    };
}
