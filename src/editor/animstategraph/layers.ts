import type { Observer, ObserverList, EventHandle } from '@playcanvas/observer';
import { Panel, Container, Button, SelectInput } from '@playcanvas/pcui';
import type { PanelArgs } from '@playcanvas/pcui';

import type { History } from '@/editor-api';

import type { Attribute } from '../inspector/attribute.type.d';
import { AttributesInspector } from '../inspector/attributes-inspector';

import type { AnimStateGraphData } from './data';

const CLASS_ANIMSTATEGRAPH = 'asset-animstategraph-inspector';
const CLASS_ANIMSTATEGRAPH_LAYER = `${CLASS_ANIMSTATEGRAPH}-layer`;
const CLASS_ANIMSTATEGRAPH_LAYER_SELECT = `${CLASS_ANIMSTATEGRAPH_LAYER}-select`;

const ANIM_SCHEMA = {
    NODE: {
        STATE: 0,
        DEFAULT_STATE: 1,
        START_STATE: 3,
        ANY_STATE: 4,
        END_STATE: 5
    },
    EDGE: {
        TRANSITION_DEFAULT: 0,
        TRANSITION: 1,
        TRANSITION_FROM_ANY: 3
    }
};

// Imported graphs can have several DEFAULT_STATE flags. Playback follows START.
function startTransition(data: AnimStateGraphData, layerKey: string) {
    for (const id of data.layers[layerKey].transitions ?? []) {
        const edge = data.transitions[id];
        if (edge && data.states[edge.from]?.name === 'START') {
            return edge;
        }
    }
}

type AnimStateGraphLayersArgs = {
    assets?: ObserverList;
    history?: History;
} & PanelArgs;

class AnimStateGraphLayers extends Panel {
    _args!: AnimStateGraphLayersArgs;

    _assets: Observer[] | null = null;

    _assetEvents: EventHandle[] = [];

    _addNewLayerButton: Button;

    _layerBase!: Container;

    _layerSort!: Container;

    _layerSelectInputValue = '';

    _layerSelect!: SelectInput;

    _suppressLayerSelectChange = false;

    _layerPanels: Panel[] = [];

    constructor(parent: Panel, args: AnimStateGraphLayersArgs) {
        args = Object.assign({ enabled: !parent.readOnly }, args);
        super(args);
        this._parent = parent;
        this._args = args;

        this._addNewLayerButton = new Button({ text: 'LAYER', icon: 'E120' });
        this._addNewLayerButton.on('click', () => {
            this._addNewLayer();
        });
        this.header.append(this._addNewLayerButton);

        this._layerBase = new Container();
        this.append(this._layerBase);

        this._layerSort = new Container();
        this._layerSort.on('child:dragend', this._onDragEnd.bind(this));
        this.append(this._layerSort);

        this._layerSelectInputValue = '';
        this._layerSelect = new SelectInput({
            class: CLASS_ANIMSTATEGRAPH_LAYER_SELECT,
            type: 'number'
        });
        this._layerSelect.on('change', (value) => {
            if (this._suppressLayerSelectChange) {
                return;
            }
            const prevLayer = this._parent._view._selectedLayer;
            const newLayer = value;
            const redo = () => {
                this._suppressLayerSelectChange = true;
                this._layerSelect.value = newLayer;
                this._suppressLayerSelectChange = false;
                this._parent._view.link(this._assets, newLayer);
                if (this._parent._stateContainer) {
                    this._parent._stateContainer.unlink();
                }
                if (this._parent._transitionContainer) {
                    this._parent._transitionContainer.unlink();
                }
            };
            const undo = () => {
                this._suppressLayerSelectChange = true;
                this._layerSelect.value = prevLayer;
                this._suppressLayerSelectChange = false;
                this._parent._view.link(this._assets, prevLayer);
                if (this._parent._stateContainer) {
                    this._parent._stateContainer.unlink();
                }
                if (this._parent._transitionContainer) {
                    this._parent._transitionContainer.unlink();
                }
            };
            this.parent.history.add({
                name: 'select layer',
                redo,
                undo
            });
            redo();
        });
    }

    _addNewLayer(name?: string) {
        const data = this._assets[0].get('data');
        const prevData = Object.assign({}, data);
        const prevLayer = this._layerSelect.value;

        const stateId = Number(`${Date.now()}${Math.floor(Math.random() * 10000)}`);
        const newState = {
            name: 'Initial State',
            id: stateId,
            speed: 1.0,
            loop: true,
            posX: 400,
            posY: 50,
            nodeType: 1
        };
        data.states[stateId] = newState;

        const startStateId = Number(`${Date.now()}${Math.floor(Math.random() * 10000)}`);
        const startState = {
            name: 'START',
            id: startStateId,
            posX: 50,
            posY: 100,
            nodeType: 3
        };
        data.states[startStateId] = startState;

        const anyStateId = Number(`${Date.now()}${Math.floor(Math.random() * 10000)}`);
        const anyState = {
            name: 'ANY',
            id: anyStateId,
            posX: 50,
            posY: 150,
            nodeType: 4
        };
        data.states[anyStateId] = anyState;

        const endStateId = Number(`${Date.now()}${Math.floor(Math.random() * 10000)}`);
        const endState = {
            name: 'END',
            id: endStateId,
            posX: 50,
            posY: 200,
            nodeType: 5
        };
        data.states[endStateId] = endState;

        const transitionId = Number(`${Date.now()}${Math.floor(Math.random() * 10000)}`);
        const newTransition = {
            from: startStateId,
            to: stateId,
            defaultTransition: true,
            edgeType: 1,
            conditions: {}
        };
        data.transitions[transitionId] = newTransition;

        const layers = this._assets[0].get('data.layers');
        const maxKey = Math.max(...Object.keys(layers));
        const key = Number.isFinite(maxKey) ? maxKey + 1 : 0;

        // anim components key their animations by layer and state name, so layer names must be unique
        const base = name || 'New Layer';
        const names = Object.values(layers).map((layer: { name: string }) => layer.name);
        let layerName = base;
        for (let i = 2; names.includes(layerName); i++) {
            layerName = `${base} ${i}`;
        }
        layers[key] = {
            name: layerName,
            states: [startStateId, anyStateId, endStateId, stateId],
            transitions: [transitionId],
            blendType: 'OVERWRITE',
            weight: 1
        };
        data.layers = layers;

        const redo = () => {
            this._assets[0].history.enabled = false;
            this._assets[0].set('data', data);
            this._parent._view.link(this._assets, key);
            this._updateLayerSelect(true);
            this._assets[0].history.enabled = true;
        };
        const undo = () => {
            this._assets[0].history.enabled = false;
            this._assets[0].set('data', prevData);
            this._parent._view.link(this._assets, prevLayer);
            this._updateLayerSelect(true);
            this._assets[0].history.enabled = true;
        };
        this.parent.history.add({
            name: 'add layer',
            redo,
            undo
        });
        redo();
        this.collapsed = false;
    }

    _deleteLayer(layerId: string) {
        const layers = this._assets[0].get('data.layers');
        const prevLayers = Object.assign({}, layers);
        const viewingDeletedLayer = this._parent._view._selectedLayer === Number(layerId);
        delete layers[layerId];

        const redo = () => {
            this._assets[0].history.enabled = false;
            this._assets[0].set('data.layers', layers);
            if (viewingDeletedLayer) {
                this._parent._view.link(this._assets, 0);
                this._updateLayerSelect(true);
            }
            this._assets[0].history.enabled = true;
        };
        const undo = () => {
            this._assets[0].history.enabled = false;
            this._assets[0].set('data.layers', prevLayers);
            if (viewingDeletedLayer) {
                this._parent._view.link(this._assets, layerId);
                this._updateLayerSelect(true);
            }
            this._assets[0].history.enabled = true;
        };
        this.parent.history.add({
            name: 'delete layer',
            redo,
            undo
        });
        redo();
    }

    _updateLayerSelect(ignoreHistory?: boolean) {
        const layers = this._assets[0].get('data.layers');
        this._layerSelect.options = Object.keys(layers).map((layerKey) => {
            return {
                v: layerKey,
                t: layers[layerKey].name
            };
        });
        this._suppressLayerSelectChange = ignoreHistory;
        this._layerSelect.value = this._parent._view._selectedLayer;
        this._suppressLayerSelectChange = false;
    }

    _updateDefaultStateSelect(defaultStateSelect: SelectInput, layerKey: string) {
        const data = this._assets[0].get('data');
        const states = data.layers[layerKey].states;
        if (!states) {
            return;
        }
        defaultStateSelect.options = states
            .map((stateKey) => {
                const state = data.states[stateKey];
                if (!state) {
                    return {};
                }
                return {
                    v: stateKey,
                    t: state.name,
                    nodeType: state.nodeType
                };
            })
            .filter((option) => {
                return option.nodeType === ANIM_SCHEMA.NODE.STATE || option.nodeType === ANIM_SCHEMA.NODE.DEFAULT_STATE;
            });
        const edge = startTransition(data, layerKey);
        defaultStateSelect.value = edge ? String(edge.to) : null;
    }

    _onDragEnd(inspector: unknown, sortedNewId: number, sortedOldId: number) {
        if (sortedNewId === sortedOldId) {
            return;
        }

        // offset id by layerBase
        const baseCount = this._layerBase._domContent.children.length;
        const newId = sortedNewId + baseCount;
        const oldId = sortedOldId + baseCount;

        const data = this._assets[0].get('data');
        const prevData = Object.assign({}, data);
        const viewingMovedLayer = this._parent._view._selectedLayer === Number(oldId);
        const layerValues = Object.values(data.layers);
        const layerMove = layerValues.splice(oldId, 1)[0];
        layerValues.splice(newId, 0, layerMove);
        Object.assign(data.layers, layerValues);

        /**
         * N.B. When updating layers transitions will change and then change back (not sure why...)
         * so need to suppress graph data events when setting data.
         * Entire data object needs to updated otherwise transitions will not change back and
         * graph generation will break on changing which layer to view (also not sure why...).
         */
        const redo = () => {
            this._assets[0].history.enabled = false;
            this._parent._view._suppressGraphDataEvents = true;
            this._assets[0].set('data', data);
            this._parent._view._suppressGraphDataEvents = false;
            if (viewingMovedLayer) {
                this._parent._view.link(this._assets, newId);
                this._updateLayerSelect(true);
            }
            this._assets[0].history.enabled = true;
        };
        const undo = () => {
            this._assets[0].history.enabled = false;
            this._parent._view._suppressGraphDataEvents = true;
            this._assets[0].set('data', prevData);
            this._parent._view._suppressGraphDataEvents = false;
            if (viewingMovedLayer) {
                this._parent._view.link(this._assets, oldId);
                this._updateLayerSelect(true);
            }
            this._assets[0].history.enabled = true;
        };
        this.parent.history.add({
            name: 'move layer',
            redo,
            undo
        });
        redo();
    }

    link(assets: Observer[]) {
        this.unlink();
        this._assets = assets;

        this._updateLayerSelect();

        const layers = this._assets[0].get('data.layers');
        this._layerPanels = [];

        Object.keys(layers).forEach((layerKey, i) => {
            const layer = layers[layerKey];
            const layerPanel = new Panel({
                class: CLASS_ANIMSTATEGRAPH_LAYER,
                collapsible: true,
                sortable: i > 0,
                headerText: layer.name,
                removable: i > 0
            });

            layerPanel.on('click:remove', () => {
                this._deleteLayer(layerKey);
            });

            const ATTRIBUTES: Attribute[] = [
                {
                    label: 'Name',
                    path: `data.layers.${layerKey}.name`,
                    type: 'string'
                },
                {
                    label: 'Default State',
                    alias: 'defaultState',
                    type: 'select',
                    args: {
                        type: 'string',
                        options: []
                    }
                },
                {
                    label: 'Blend Type',
                    path: `data.layers.${layerKey}.blendType`,
                    type: 'select',
                    args: {
                        type: 'string',
                        options: [
                            {
                                v: 'OVERWRITE',
                                t: 'Overwrite'
                            },
                            {
                                v: 'ADDITIVE',
                                t: 'Additive'
                            }
                        ]
                    }
                },
                {
                    label: 'Blend Weight',
                    path: `data.layers.${layerKey}.weight`,
                    type: 'slider',
                    args: {
                        min: 0,
                        max: 1
                    }
                }
            ];
            const attributesInspector = new AttributesInspector({
                assets: this._args.assets,
                history: this._args.history,
                attributes: ATTRIBUTES
            });

            attributesInspector.getField(`data.layers.${layerKey}.name`).enabled = i > 0;

            this._assetEvents = [];
            this._assetEvents.push(
                this._assets[0].on('*:set', (path, value, valueOld, remote) => {
                    if (path === `data.layers.${layerKey}.name`) {
                        const layers = this._assets[0].get('data.layers');
                        const taken = Object.keys(layers).some((k) => k !== `${layerKey}` && layers[k].name === value);
                        if (taken && !remote) {
                            editor.call('status:error', `A layer named "${value}" already exists.`);
                            const history = this._assets[0].history.enabled;
                            this._assets[0].history.enabled = false;
                            this._assets[0].set(path, valueOld);
                            this._assets[0].history.enabled = history;
                            return;
                        }
                        layerPanel.headerText = value;
                        this._updateLayerSelect(true);
                    }
                })
            );

            this._updateDefaultStateSelect(attributesInspector.getField('defaultState'), layerKey);
            const stateNamePathRegex = /^data\.states\.\d*\.name$/;
            this._assetEvents.push(
                this._assets[0].on('*:set', (path) => {
                    if (
                        path.match(stateNamePathRegex) ||
                        path === `data.layers.${layerKey}.states` ||
                        /^data\.transitions\.\d+\.to$/.test(path)
                    ) {
                        this._updateDefaultStateSelect(attributesInspector.getField('defaultState'), layerKey);
                    }
                })
            );
            attributesInspector.getField('defaultState').on('change', (value) => {
                const data = this._assets[0].get('data');
                const edge = startTransition(data, layerKey);
                if (!edge || value === null || value === undefined || String(edge.to) === String(value)) {
                    return;
                }
                data.layers[layerKey].states.forEach((stateKey) => {
                    if (data.states[stateKey] && data.states[stateKey].nodeType === ANIM_SCHEMA.NODE.DEFAULT_STATE) {
                        data.states[stateKey].nodeType = ANIM_SCHEMA.NODE.STATE;
                    }
                });
                data.states[value].nodeType = ANIM_SCHEMA.NODE.DEFAULT_STATE;
                edge.to = Number(value);
                this._assets[0].set('data', data);
            });

            attributesInspector.link(this._assets);
            layerPanel.append(attributesInspector);

            if (layerPanel.sortable) {
                this._layerSort.append(layerPanel);
            } else {
                this._layerBase.append(layerPanel);
            }
            this._layerPanels.push(layerPanel);
        });

        document.getElementById('layout-viewport').prepend(this._layerSelect.dom);
    }

    unlink() {
        super.unlink();
        if (this._layerPanels) {
            this._layerPanels.forEach((layerPanel) => {
                if (layerPanel.sortable) {
                    this._layerSort.remove(layerPanel);
                } else {
                    this._layerBase.remove(layerPanel);
                }
            });
            this._layerPanels = [];
        }
        if (this._assetEvents) {
            this._assetEvents.forEach((evt) => evt.unbind());
            this._assetEvents = [];
        }
        try {
            document.getElementById('layout-viewport').removeChild(this._layerSelect.dom);
        } catch (e) {
            // element already removed
        }
    }
}

export { AnimStateGraphLayers };
