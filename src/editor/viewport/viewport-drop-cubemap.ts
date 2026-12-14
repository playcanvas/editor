import { MeshInstance } from 'playcanvas';
import type { Entity } from 'playcanvas';

import { getCubemapLighting } from '@/common/cubemap-lighting';
import { config } from '@/editor/config';

editor.once('load', () => {
    const app = editor.call('viewport:app');
    if (!app) {
        return;
    } // webgl not available

    const canvas = editor.call('viewport:canvas');
    let evtPickHover = null;
    let hoverSkybox = null;
    let hoverMaterial = null;
    let hoverCubemap = null;
    let hoverEntity;
    let hoverMeshInstance = null;
    const hoverSkyboxFields = ['cubeMap', 'envAtlas'];

    const onLeave = function () {
        if (hoverSkybox) {
            app.scene.setSkybox(hoverSkybox);
            hoverSkybox = null;
            editor.call('viewport:render');
        }

        if (hoverMaterial) {
            for (let i = 0; i < hoverSkyboxFields.length; i++) {
                const field = hoverSkyboxFields[i];
                hoverMaterial[field] = hoverMaterial._hoverCubeMap[field];
            }
            hoverMaterial.update();
            delete hoverMaterial._hoverCubeMap;
            hoverMaterial = null;

            editor.call('viewport:render');
        }
    };

    const setCubemap = function () {
        if (hoverEntity) {
            hoverMaterial = hoverMeshInstance.material;

            if (hoverMaterial) {
                if (!hoverMaterial._hoverCubeMap) {
                    hoverMaterial._hoverCubeMap = {};
                    for (let i = 0; i < hoverSkyboxFields.length; i++) {
                        const field = hoverSkyboxFields[i];
                        hoverMaterial._hoverCubeMap[field] = hoverMaterial[field];
                    }
                }

                // the prefiltered lighting is an env atlas; legacy prefiltered cubemaps are not previewed
                const lighting = getCubemapLighting(hoverCubemap.resources);
                hoverMaterial.cubeMap = lighting.cubeMap;
                hoverMaterial.envAtlas = lighting.envAtlas ?? null;

                hoverMaterial.update();

                editor.call('viewport:render');
            }
        } else {
            if (!hoverSkybox) {
                hoverSkybox = [null, null, null, null, null, null];
                const id = editor.call('sceneSettings').get('render.skybox');
                if (id) {
                    const engineCubemap = app.assets.get(id);
                    if (engineCubemap) {
                        hoverSkybox = engineCubemap.resources;
                    }
                }
            }

            if (hoverCubemap) {
                app.scene.setSkybox(hoverCubemap.resources);
            }

            editor.call('viewport:render');
        }
    };

    const onHover = function (entity: Entity | null, meshInstance: MeshInstance | null): void {
        if (entity === hoverEntity && meshInstance === hoverMeshInstance) {
            return;
        }

        onLeave();

        hoverEntity = entity;
        hoverMeshInstance = meshInstance;

        setCubemap();
    };

    const onPickHover = function (node: Entity | null, picked: MeshInstance | unknown): void {
        let meshInstance = null;

        if (node && node._icon) {
            node = node._getEntity();
        }

        if (!node) {
            onHover(null, null);
            return;
        }

        if (picked instanceof MeshInstance) {
            meshInstance = picked;
        }

        if (node.model && meshInstance && (!meshInstance.node._parent || !meshInstance.node._parent._icon)) {
            onHover(node, meshInstance);
        } else {
            onHover(null, null);
        }
    };

    const onCubemapLoad = function () {
        setCubemap();
    };

    editor.call('drop:target', {
        ref: canvas,
        type: 'asset.cubemap',
        hole: true,
        drop: function (type: string, data: { id: string }) {
            if (!config.scene.id) {
                return;
            }

            if (evtPickHover) {
                evtPickHover.unbind();
                evtPickHover = null;
            }

            hoverCubemap.off('load', onCubemapLoad);

            onLeave();

            if (hoverEntity) {
                let materialId;
                if (hoverEntity.model.type === 'asset') {
                    const ind = hoverEntity.model.model.meshInstances.indexOf(hoverMeshInstance);

                    if (hoverEntity.model.mapping && hoverEntity.model.mapping[ind]) {
                        materialId = hoverEntity.model.mapping[ind];
                    } else if (hoverEntity.model.asset) {
                        const modelAsset = editor.call('assets:get', hoverEntity.model.asset);

                        if (modelAsset && ind !== -1) {
                            materialId = modelAsset.get(`data.mapping.${ind}.material`);
                        }
                    }
                } else if (hoverEntity.model.materialAsset) {
                    materialId = hoverEntity.model.materialAsset.id;
                }

                if (materialId) {
                    const materialAsset = editor.call('assets:get', materialId);
                    if (materialAsset) {
                        materialAsset.set('data.cubeMap', hoverCubemap.id);
                    }
                }
                editor.call('viewport:render');
            } else {
                editor.call('sceneSettings').set('render.skybox', hoverCubemap.id);
                app.scene.setSkybox(hoverCubemap.resources);
                editor.call('viewport:render');
            }
        },
        over: function (type: string, data: { id: string }) {
            if (!config.scene.id) {
                return;
            }

            hoverCubemap = app.assets.get(parseInt(data.id, 10));
            if (!hoverCubemap) {
                return;
            }

            hoverCubemap.loadFaces = true;
            app.assets.load(hoverCubemap);
            hoverCubemap.on('load', onCubemapLoad);

            hoverEntity = undefined;
            hoverMeshInstance = null;

            evtPickHover = editor.on('viewport:pick:hover', onPickHover);
            onHover(null, null);
        },
        leave: function () {
            if (!config.scene.id) {
                return;
            }

            if (evtPickHover) {
                evtPickHover.unbind();
                evtPickHover = null;
            }

            hoverCubemap.off('load', onCubemapLoad);

            onLeave();
        }
    });
});
