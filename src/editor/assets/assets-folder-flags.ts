import type { Observer } from '@playcanvas/observer';

import { collectFolderTargets, planFlagChanges } from './folder-flags';
import type { FolderFlag } from './folder-flags';

type AssetObserver = Observer & { history?: { enabled: boolean } };

editor.once('load', () => {
    // the same assets whose own Exclude / Preload the asset inspector shows: runtime assets that are
    // not folders, not legacy scripts, and for preload not a font's descriptor or atlas, whose flag
    // the font writes through to them
    const accepts = (flag: FolderFlag) => {
        const legacyScripts = editor.call('settings:project').get('useLegacyScripts');
        return (asset: Observer) => {
            const type = asset.get('type');
            if (type === 'folder' || asset.get('source')) {
                return false;
            }
            if (type === 'script' && legacyScripts) {
                return false;
            }
            if (flag === 'preload' && editor.call('fonts:isMirror', asset)) {
                return false;
            }
            return true;
        };
    };

    editor.method('assets:folder:flagTargets', (folders: Observer[], flag: FolderFlag): Observer[] => {
        return collectFolderTargets(folders, editor.call('assets:list') as Observer[], accepts(flag));
    });

    // writes with the assets' own history off, so the bulk write is one undoable action rather than
    // one per asset. a font writes its preload through to its descriptor and atlas, so theirs is
    // kept quiet too, or an undo would record new actions and cut off the redo
    const apply = (flag: FolderFlag, entries: { id: number; value: unknown }[]) => {
        const writes: [AssetObserver, unknown][] = [];
        entries.forEach(({ id, value }) => {
            const asset = editor.call('assets:get', id) as AssetObserver | null;
            if (asset) {
                writes.push([asset, value]);
            }
        });

        const quiet = new Set<AssetObserver>(writes.map(([asset]) => asset));
        if (flag === 'preload' && writes.some(([asset]) => asset.get('type') === 'font')) {
            (editor.call('assets:list') as AssetObserver[]).forEach((asset) => {
                if (editor.call('fonts:isMirror', asset)) {
                    quiet.add(asset);
                }
            });
        }

        const restore = new Map<AssetObserver, boolean>();
        quiet.forEach((asset) => {
            if (asset.history) {
                restore.set(asset, asset.history.enabled);
                asset.history.enabled = false;
            }
        });
        try {
            writes.forEach(([asset, value]) => {
                if (value === undefined) {
                    asset.unset(flag);
                } else {
                    asset.set(flag, value);
                }
            });
        } finally {
            restore.forEach((enabled, asset) => {
                asset.history.enabled = enabled;
            });
        }
    };

    // sets a flag on every asset inside the folders, subfolders included, as one undoable action.
    // returns how many assets changed
    editor.method('assets:folder:setFlag', (folders: Observer[], flag: FolderFlag, value: boolean): number => {
        if (!editor.call('permissions:write')) {
            return 0;
        }

        const targets = editor.call('assets:folder:flagTargets', folders, flag) as Observer[];
        const changes = planFlagChanges(targets, flag, value);
        if (!changes.length) {
            return 0;
        }

        const redo = () =>
            apply(
                flag,
                changes.map(({ id }) => ({ id, value }))
            );
        const undo = () =>
            apply(
                flag,
                changes.map(({ id, previous }) => ({ id, value: previous }))
            );

        editor.api.globals.history.add({
            name: `assets folder ${flag}`,
            combine: false,
            undo,
            redo
        });

        redo();
        return changes.length;
    });
});
