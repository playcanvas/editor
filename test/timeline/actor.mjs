/* global window */
import { model } from './model.mjs';

export async function addActor(page) {
    for (const name of ['Actor.glb', 'Clips.glb']) {
        const bytes = model(name === 'Clips.glb').toString('base64');
        await page.evaluate(
            async ({ name, bytes }) => {
                const file = new File([Uint8Array.from(atob(bytes), (x) => x.charCodeAt(0))], name, {
                    type: 'model/gltf-binary'
                });
                await window.editor.api.globals.assets.upload({ name, type: 'scene', file, preload: true });
            },
            { name, bytes }
        );
    }
    await page.waitForFunction(() =>
        ['SlowCycle.glb', 'FastCycle.glb', 'Actor'].every((n) =>
            window.editor.api.globals.assets.list().some((a) => a.get('name') === n)
        )
    );
    const id = await page.evaluate(async () => {
        const api = window.editor.api.globals;
        const asset = api.assets.list().find((a) => a.get('name') === 'Actor' && a.get('type') === 'template');
        const [e] = await api.assets.instantiateTemplates([asset], api.entities.root);
        return e.get('resource_id');
    });
    await page.evaluate(async (id) => {
        const e = window.editor,
            api = e.api.globals,
            app = e.call('viewport:app'),
            entity = api.entities.get(id);
        const data = e.call('schema:animstategraph:getDefaultData');
        data.states[3].name = 'Walk';
        data.states[4] = { ...data.states[3], name: 'Run', id: 4, posY: 180, nodeType: 0, defaultState: false };
        data.layers[0].states.push(4);
        const graph = await api.assets.createAnimStateGraph({ name: 'Motion', data, preload: true });
        const animationAssets = {};
        for (const [state, n] of [
            ['Walk', 'SlowCycle.glb'],
            ['Run', 'FastCycle.glb']
        ]) {
            const asset = api.assets.list().find((a) => a.get('name') === n);
            asset.set('preload', true);
            const aid = asset.get('id');
            animationAssets['Base:' + state] = { asset: aid };
            const a = app.assets.get(aid);
            await new Promise((resolve) => {
                a.ready(resolve);
                app.assets.load(a);
            });
        }
        entity.addComponent('anim', { stateGraphAsset: graph.get('id'), animationAssets, activate: false });
    }, id);
    await page.waitForFunction((id) => {
        const e = window.editor.api.globals.entities.get(id).viewportEntity;
        return (
            e.anim?.baseLayer?.states.includes('Run') &&
            e.findComponents('render').filter((r) => r.meshInstances[0]?.skinInstance?.bones?.length === 23).length ===
                9
        );
    }, id);
    return id;
}
