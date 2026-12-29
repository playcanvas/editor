/* global window, AudioNode, AudioBufferSourceNode, AudioDestinationNode, GainNode, PannerNode */

import { addActor } from './actor.mjs';

// Duration distinguishes the two background sources in the scheduling assertions.
function wav(seconds, frequency) {
    const rate = frequency ? 8000 : 48000;
    const frames = Math.round(rate * seconds);
    const b = Buffer.alloc(44 + 2 * frames);
    b.write('RIFF');
    b.writeUInt32LE(b.length - 8, 4);
    b.write('WAVEfmt ', 8);
    b.writeUInt32LE(16, 16);
    b.writeUInt16LE(1, 20);
    b.writeUInt16LE(1, 22);
    b.writeUInt32LE(rate, 24);
    b.writeUInt32LE(2 * rate, 28);
    b.writeUInt16LE(2, 32);
    b.writeUInt16LE(16, 34);
    b.write('data', 36);
    b.writeUInt32LE(frames * 2, 40);
    if (frequency) {
        for (let i = 0; i < frames; i++) {
            b.writeInt16LE(Math.round(6000 * Math.sin((2 * Math.PI * frequency * i) / rate)), 44 + i * 2);
        }
        return b;
    }
    // Two rectangular pulses for onset and Clip In checks.
    for (const offset of [4800, 14400]) {
        for (let i = offset; i < offset + 2400; i++) b.writeInt16LE(8192, 44 + i * 2);
    }
    return b;
}

// Observe live output without scheduling or modifying any playback in the Launcher.
export function observe() {
    const taps = [];
    const gains = [];
    const active = new Set();
    const disconnect = AudioNode.prototype.disconnect;
    AudioNode.prototype.disconnect = function (...args) {
        const result = Reflect.apply(disconnect, this, args);
        if (!args.length) active.delete(this);
        return result;
    };
    window['voices'] = () => [active.size, new Set([...active].map((source) => source.buffer)).size];
    const panners = [];
    const starts = [];
    const connect = AudioNode.prototype.connect;
    const start = AudioBufferSourceNode.prototype.start;
    AudioNode.prototype.connect = function (...args) {
        const result = Reflect.apply(connect, this, args);
        if (this instanceof AudioBufferSourceNode && args[0] instanceof GainNode) gains.push(args[0]);
        if (this instanceof PannerNode) panners.push(this);
        if (this instanceof GainNode && args[0] instanceof AudioDestinationNode) {
            const tap = this.context.createAnalyser();
            tap.fftSize = 32768;
            Reflect.apply(connect, this, [tap]);
            taps.push(tap);
        }
        return result;
    };
    const reservations = new WeakMap();
    const stop = AudioBufferSourceNode.prototype.stop;
    AudioBufferSourceNode.prototype.stop = function (...args) {
        const reservation = reservations.get(this);
        if (reservation && args.length && reservation.until === undefined) reservation.until = args[0];
        return Reflect.apply(stop, this, args);
    };
    AudioBufferSourceNode.prototype.start = function (...args) {
        const result = Reflect.apply(start, this, args);
        if (this.buffer?.duration > 0.1) active.add(this);
        if (this.buffer?.duration > 0.1)
            starts.push({
                time: args[0],
                offset: args[1],
                duration: this.buffer.duration,
                playbackRate: this.playbackRate.value
            });
        if (this.buffer?.duration > 0.1) reservations.set(this, starts.at(-1));
        return result;
    };
    // Compare a recent block against the two decoded sources. Only scalar
    // diagnostics leave the page. Both clips have unity pitch and centered pan.
    window['mixError'] = () => {
        const tap = taps.at(-1);
        const sources = [...active];
        const rate = tap.context.sampleRate;
        const block = new Float32Array(tap.fftSize);
        // Reject a torn snapshot if the render thread advances during the copy.
        let now = tap.context.currentTime;
        for (let attempt = 0; ; attempt++) {
            tap.getFloatTimeDomainData(block);
            if (now === tap.context.currentTime) break;
            if (attempt === 4) throw Error('Unable to sample a stable audio block');
            now = tap.context.currentTime;
        }
        let energy = 0,
            error = 0;
        const inputs = sources.map((source) => {
            const record = reservations.get(source);
            const channels = Array.from({ length: source.buffer.numberOfChannels }, (_, c) =>
                source.buffer.getChannelData(c)
            );
            return { record, channels };
        });
        for (let i = block.length - 2048; i < block.length; i++) {
            const time = now + (i - block.length) / rate;
            let expected = 0;
            for (const { record, channels } of inputs) {
                const elapsed = time - record.time;
                const pos = Math.round((record.offset + elapsed) * rate);
                const gain =
                    record.duration > 120 ? (record.offset - 10 + elapsed) / 2 : (20 - record.offset - elapsed) / 2;
                for (const channel of channels) expected += (channel[pos] * gain) / channels.length;
            }
            error += (block[i] - expected) ** 2;
            energy += expected ** 2;
        }
        return { voices: sources.length, energy, relative: Math.sqrt(error / energy) };
    };
    window['soundReport'] = (since = 0) => {
        const tap = taps.at(-1);
        const data = new Float32Array(32768);
        tap?.getFloatTimeDomainData(data);
        const rate = tap?.context.sampleRate || 48000;
        const now = tap?.context.currentTime;
        const edges = [];
        let max = 0;
        let peak = 0;
        for (let i = 1; i < data.length; i++) {
            max = Math.max(max, Math.abs(data[i]));
            if (now - (data.length - i) / rate >= since && data[i] > 0.12 !== data[i - 1] > 0.12) edges.push(i);
            if (i > data.length - rate * 0.06) peak = Math.max(peak, Math.abs(data[i]));
        }
        return {
            starts,
            max,
            now,
            edges: edges.slice(0, 6),
            peak,
            rate,
            buses: taps.length,
            gains: gains.slice(-2).map((g) => g.gain.value),
            spatial: panners.map((p) => [p.positionX.value, p.positionY.value, p.positionZ.value]),
            state: tap?.context.state
        };
    };
}

export async function populateSound(page) {
    await addActor(page);
    for (const [name, seconds, frequency] of [
        ['pulse.wav', 1, 0],
        ['effectA.wav', 0.8, 250],
        ['effectB.wav', 0.408, 500],
        ['toneA.wav', 100, 320],
        ['toneB.wav', 130, 640]
    ]) {
        const bytes = wav(seconds, frequency).toString('base64');
        await page.evaluate(
            async ({ name, bytes }) => {
                const file = new File([Uint8Array.from(atob(bytes), (c) => c.charCodeAt(0))], name, {
                    type: 'audio/wav'
                });
                await window.editor.api.globals.assets.upload({ name, type: 'audio', file, preload: false });
            },
            { name, bytes }
        );
    }
    await page.evaluate(() => {
        const api = window.editor.api.globals;
        for (const [target, names] of Object.entries({
            Box: ['pulse', 'toneA', 'toneB'],
            Actor: ['effectA', 'effectB']
        })) {
            const slots = {};
            for (const [i, name] of names.entries()) {
                const asset = api.assets
                    .list()
                    .find((a) => a.get('type') === 'audio' && a.get('name').split('.')[0] === name);
                slots[i] = {
                    name,
                    asset: asset.get('id'),
                    volume: 1,
                    pitch: 1,
                    autoPlay: false,
                    loop: false,
                    overlap: false,
                    startTime: 0,
                    duration: 0
                };
            }
            api.entities
                .list()
                .find((e) => e.get('name') === target)
                .addComponent('sound', { positional: false, slots });
        }
    });
}

export async function suspendOnStart(page) {
    await page.addInitScript(() => {
        window.AudioContext = class extends window.AudioContext {
            constructor(options) {
                super(options);
                void this.suspend();
            }
        };
    });
}
