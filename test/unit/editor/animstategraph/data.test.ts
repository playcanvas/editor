import { expect } from 'chai';
import { describe, it } from 'mocha';

import { animStateKeys, modifyAnimStateGraph } from '../../../../src/editor/animstategraph/data';
import type { AnimStateGraphData, AnimStateGraphOperation } from '../../../../src/editor/animstategraph/data';

// one layer: START, ANY, END, a default Idle and Walk, with Idle -> Walk gated on `speed`
const graph = (): AnimStateGraphData => ({
    layers: {
        0: { name: 'Base', states: [0, 1, 2, 3, 4], transitions: [0, 1], blendType: 'OVERWRITE', weight: 1 }
    },
    states: {
        0: { id: 0, name: 'START', nodeType: 3 },
        1: { id: 1, name: 'ANY', nodeType: 4 },
        2: { id: 2, name: 'END', nodeType: 5 },
        3: { id: 3, name: 'Idle', nodeType: 1, speed: 1, loop: true },
        4: { id: 4, name: 'Walk', nodeType: 0, speed: 1, loop: true }
    },
    transitions: {
        0: { from: 0, to: 3, defaultTransition: true, edgeType: 1, conditions: {} },
        1: {
            from: 3,
            to: 4,
            edgeType: 1,
            priority: 0,
            conditions: { 0: { parameterName: 'speed', predicate: 'GREATER_THAN', value: 0.5 } }
        }
    },
    parameters: {
        0: { name: 'speed', type: 'FLOAT', value: 0 }
    }
});

const modify = (ops: AnimStateGraphOperation[], data = graph()) => modifyAnimStateGraph(data, ops);

describe('modifyAnimStateGraph', () => {
    it('returns a modified copy and leaves the input untouched', () => {
        const input = graph();
        const { data } = modify([{ kind: 'state.update', id: 4, properties: { name: 'Run' } }], input);

        expect(data.states[4].name).to.equal('Run');
        expect(input).to.deep.equal(graph());
    });

    it('rejects missing or unknown operations', () => {
        expect(() => modify([])).to.throw('At least one anim state graph operation is required.');
        expect(() => modify([{ kind: 'state.explode' }])).to.throw('Operation 0 has unsupported kind "state.explode".');
    });

    it('adds a layer with its special states and default transition', () => {
        const { data, ids } = modify([{ kind: 'layer.add', name: 'Upper', properties: { weight: 0.5 } }]);
        const layer = data.layers[1];

        expect(ids).to.deep.equal([{ kind: 'layer.add', id: 1 }]);
        expect(layer).to.include({ name: 'Upper', blendType: 'OVERWRITE', weight: 0.5 });
        expect(layer.states.map((id: number) => data.states[id].nodeType).sort()).to.deep.equal([1, 3, 4, 5]);
        expect(layer.transitions).to.have.length(1);

        const transition = data.transitions[layer.transitions[0]];
        expect(transition.defaultTransition).to.equal(true);
        expect(data.states[transition.from].nodeType).to.equal(3);
        expect(data.states[transition.to].name).to.equal('Initial State');
    });

    it('updates a layer and moves its default state', () => {
        const { data } = modify([
            { kind: 'layer.update', id: 0, properties: { name: 'Body', blendType: 'ADDITIVE', defaultStateId: 4 } }
        ]);

        expect(data.layers[0]).to.include({ name: 'Body', blendType: 'ADDITIVE' });
        expect(data.states[3].nodeType).to.equal(0);
        expect(data.states[4].nodeType).to.equal(1);
        expect(data.transitions[0].to).to.equal(4);
        expect(() => modify([{ kind: 'layer.update', id: 0, properties: { weight: 2 } }])).to.throw(
            'Layer weight must be between 0 and 1.'
        );
    });

    it('removes a layer with its states and transitions, but never the base layer', () => {
        const added = modify([{ kind: 'layer.add', name: 'Upper' }]).data;
        const { data } = modify([{ kind: 'layer.remove', id: 1 }], added);

        expect(data).to.deep.equal(graph());
        expect(() => modify([{ kind: 'layer.remove', id: 0 }])).to.throw(
            'Layer 0 is the base layer and cannot be removed.'
        );
    });

    it('reorders layers above the base layer', () => {
        const added = modify([
            { kind: 'layer.add', name: 'A' },
            { kind: 'layer.add', name: 'B' }
        ]).data;
        const { data } = modify([{ kind: 'layer.move', id: 2, index: 1 }], added);

        expect(Object.values(data.layers).map((layer) => layer.name)).to.deep.equal(['Base', 'B', 'A']);
        expect(() => modify([{ kind: 'layer.move', id: 1, index: 0 }], added)).to.throw(
            'The base layer cannot be moved.'
        );
    });

    it('adds and updates a state, keeping names unique per layer', () => {
        const { data, ids } = modify([
            { kind: 'state.add', layerId: 0, name: 'Jump', properties: { speed: 2, loop: false } },
            { kind: 'state.update', id: 5, properties: { posX: 10 } }
        ]);

        expect(ids).to.deep.equal([{ kind: 'state.add', id: 5 }]);
        expect(data.layers[0].states).to.include(5);
        expect(data.states[5]).to.include({ id: 5, name: 'Jump', speed: 2, loop: false, posX: 10, nodeType: 0 });
        expect(() => modify([{ kind: 'state.add', layerId: 0, name: 'Walk' }])).to.throw(
            'State name "Walk" already exists in layer 0.'
        );
        expect(() => modify([{ kind: 'state.add', layerId: 0, name: ' Bad' }])).to.throw('State name must contain');
        expect(() => modify([{ kind: 'state.update', id: 0, properties: { name: 'Begin' } }])).to.throw(
            'Special state 0 only supports position updates.'
        );
    });

    it('removes a state along with the transitions that reference it', () => {
        const { data } = modify([{ kind: 'state.remove', id: 4 }]);

        expect(data.states).to.not.have.property('4');
        expect(data.layers[0].states).to.deep.equal([0, 1, 2, 3]);
        expect(data.transitions).to.not.have.property('1');
        expect(data.layers[0].transitions).to.deep.equal([0]);
        expect(() => modify([{ kind: 'state.remove', id: 3 }])).to.throw('Special/default state 3 cannot be removed.');
    });

    it('adds transitions with edge type and priority derived from the graph', () => {
        const { data, ids } = modify([
            { kind: 'transition.add', layerId: 0, from: 3, to: 4, properties: { time: 0.2 } },
            { kind: 'transition.add', layerId: 0, from: 1, to: 4 }
        ]);

        expect(ids).to.deep.equal([
            { kind: 'transition.add', id: 2 },
            { kind: 'transition.add', id: 3 }
        ]);
        expect(data.layers[0].transitions).to.deep.equal([0, 1, 2, 3]);
        expect(data.transitions[2]).to.include({ from: 3, to: 4, edgeType: 1, priority: 1, time: 0.2 });
        expect(data.transitions[3]).to.include({ from: 1, to: 4, edgeType: 3, priority: 0 });
        expect(() => modify([{ kind: 'transition.add', layerId: 0, from: 4, to: 0 }])).to.throw(
            'Transition 4 -> 0 is not allowed by the anim state graph schema.'
        );
    });

    it('updates, reprioritizes and removes transitions, but leaves the default one alone', () => {
        const added = modify([{ kind: 'transition.add', layerId: 0, from: 3, to: 4 }]).data;
        const moved = modify([{ kind: 'transition.move', id: 2, index: 0 }], added).data;

        expect(moved.transitions[2].priority).to.equal(0);
        expect(moved.transitions[1].priority).to.equal(1);

        const { data } = modify(
            [
                { kind: 'transition.update', id: 1, properties: { exitTime: 0.75, interruptionSource: 'NEXT_STATE' } },
                { kind: 'transition.remove', id: 2 }
            ],
            added
        );
        expect(data.transitions[1]).to.include({ exitTime: 0.75, interruptionSource: 'NEXT_STATE' });
        expect(data.transitions).to.not.have.property('2');
        expect(data.layers[0].transitions).to.deep.equal([0, 1]);

        expect(() => modify([{ kind: 'transition.remove', id: 0 }])).to.throw(
            'Default transition 0 cannot be removed.'
        );
        expect(() => modify([{ kind: 'transition.update', id: 0, properties: { time: 1 } }])).to.throw(
            'Default transition 0 cannot be modified.'
        );
    });

    it('adds, updates and removes conditions', () => {
        const { data, ids } = modify([
            { kind: 'condition.add', transitionId: 1, properties: { parameterName: 'speed', value: 2 } },
            { kind: 'condition.update', transitionId: 1, id: 0, properties: { predicate: 'LESS_THAN', value: 1 } }
        ]);

        expect(ids).to.deep.equal([{ kind: 'condition.add', id: 1 }]);
        expect(data.transitions[1].conditions).to.deep.equal({
            0: { parameterName: 'speed', predicate: 'LESS_THAN', value: 1 },
            1: { parameterName: 'speed', predicate: 'EQUAL_TO', value: 2 }
        });

        const removed = modify([{ kind: 'condition.remove', transitionId: 1, id: 0 }]).data;
        expect(removed.transitions[1].conditions).to.deep.equal({});
        expect(() =>
            modify([{ kind: 'condition.add', transitionId: 1, properties: { parameterName: 'jump', value: 1 } }])
        ).to.throw('Parameter "jump" not found.');
    });

    it('adds a parameter and validates its value against its type', () => {
        const { data, ids } = modify([{ kind: 'parameter.add', name: 'grounded', type: 'BOOLEAN', value: true }]);

        expect(ids).to.deep.equal([{ kind: 'parameter.add', id: 1 }]);
        expect(data.parameters[1]).to.deep.equal({ name: 'grounded', type: 'BOOLEAN', value: true });
        expect(() => modify([{ kind: 'parameter.add', name: 'count', type: 'INTEGER', value: 1.5 }])).to.throw(
            'Parameter "count" value must be an integer for INTEGER.'
        );
        expect(() => modify([{ kind: 'parameter.add', name: 'speed', type: 'FLOAT', value: 0 }])).to.throw(
            'Parameter name "speed" already exists.'
        );
    });

    it('carries parameter renames and type changes into the conditions that use it', () => {
        const renamed = modify([{ kind: 'parameter.update', id: 0, properties: { name: 'velocity' } }]).data;

        expect(renamed.parameters[0].name).to.equal('velocity');
        expect(renamed.transitions[1].conditions[0].parameterName).to.equal('velocity');

        const retyped = modify([{ kind: 'parameter.update', id: 0, properties: { type: 'BOOLEAN' } }]).data;
        expect(retyped.parameters[0]).to.include({ type: 'BOOLEAN', value: false });
        expect(retyped.transitions[1].conditions[0]).to.include({ predicate: 'EQUAL_TO', value: true });
    });

    it('removes a parameter only once no condition uses it', () => {
        expect(() => modify([{ kind: 'parameter.remove', id: 0 }])).to.throw(
            'Parameter "speed" is used by a condition; remove those conditions first.'
        );

        const { data } = modify([
            { kind: 'condition.remove', transitionId: 1, id: 0 },
            { kind: 'parameter.remove', id: 0 }
        ]);
        expect(data.parameters).to.deep.equal({});
    });

    it('rejects a result that breaks the graph schema', () => {
        const broken = graph();
        broken.parameters[0].value = 'fast';

        expect(() => modify([{ kind: 'state.update', id: 4, properties: { posX: 1 } }], broken)).to.throw(
            'Parameter "speed" value must be a finite number for FLOAT.'
        );
    });
});

describe('animStateKeys', () => {
    it('keys every non-special state by layer and state name', () => {
        const { data } = modify([{ kind: 'layer.add', name: 'Upper' }]);

        expect([...animStateKeys(data)]).to.deep.equal([
            [3, 'Base:Idle'],
            [4, 'Base:Walk'],
            [5, 'Upper:Initial State']
        ]);
    });
});
