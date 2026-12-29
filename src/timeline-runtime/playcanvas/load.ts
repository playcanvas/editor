import type { Asset, Entity, AssetRegistry } from 'playcanvas';

export function load(asset: Asset, entity: Entity, signal: AbortSignal, registry: AssetRegistry) {
    return new Promise<void>((resolve, reject) => {
        const finish = (reason?: unknown) => {
            clearTimeout(timer);
            for (const event of events) event.off();
            signal.removeEventListener('abort', cancel);
            if (reason) reject(Error(entity.path + ' / ' + asset.name + ': ' + String(reason)));
            else resolve();
        };
        const cancel = () => finish('Cancelled');
        const timer = setTimeout(() => finish('Load timed out'), 20000);
        const events = [
            asset.once('load', () => finish()),
            asset.once('error', (error) => finish(error || 'Load failed')),
            asset.once('remove', () => finish('Asset removed'))
        ];
        signal.addEventListener('abort', cancel);
        try {
            registry.load(asset, { force: asset.loaded && !asset.loading });
        } catch (error) {
            finish(error);
        }
    });
}
