import { Quat, Script, Vec3 } from 'playcanvas';

const TAU = Math.PI * 2;
const Z = new Vec3(0, 0, 1);
const tmp = new Quat();

// each wheel's turns per escape-wheel turn, from the tooth counts of the train (wheel / pinion)
const TRAIN = {
    'Escape Wheel': 1,
    'Third Wheel': -1 / 8,
    'Centre Wheel': 1 / (8 * 9),
    'Great Wheel': -1 / (8 * 9 * 12)
};

/**
 * Runs the skeleton clock: a seconds pendulum, a deadbeat escapement that steps the escape wheel one
 * tooth every two beats, the going train geared from it, and hands set to the local time.
 */
export class Clockwork extends Script {
    static scriptName = 'clockwork';

    /**
     * Beats per hour. 3600 is a seconds pendulum.
     *
     * @attribute
     */
    beatsPerHour = 3600;

    /**
     * Pendulum swing either side of vertical, in degrees.
     *
     * @attribute
     */
    amplitude = 4;

    /**
     * Teeth on the escape wheel.
     *
     * @attribute
     */
    escapeTeeth = 30;

    /**
     * Runs the clock faster or slower than real time.
     *
     * @attribute
     * @range [0, 60]
     */
    timeScale = 1;

    initialize() {
        this.t = 0;
        this.parts = [];
        const add = (name, fn) => {
            const e = this.entity.findByName(name);
            if (e) this.parts.push({ e, rest: e.getLocalRotation().clone(), fn });
        };
        for (const [name, ratio] of Object.entries(TRAIN)) add(name, (steps) => steps / this.escapeTeeth * ratio * 360);
        this.pendulum = this.entity.findByName('Pendulum');
        this.pendulumRest = this.pendulum?.getLocalRotation().clone();
        this.hour = this.entity.findByName('Hour Hand');
        this.minute = this.entity.findByName('Minute Hand');
        this.handRest = [this.hour, this.minute].map(h => h?.getLocalRotation().clone());
    }

    update(dt) {
        this.t += dt * this.timeScale;
        const beat = 3600 / this.beatsPerHour;
        const phase = this.t / (2 * beat) * TAU;
        if (this.pendulum) {
            // the pose in the model is at full swing, so swing about the vertical, not the rest pose
            tmp.setFromAxisAngle(Z, -this.amplitude * Math.cos(phase));
            this.pendulum.setLocalRotation(tmp);
        }
        // the wheel is held between beats, then drops a half tooth with a little recoil
        const beats = this.t / beat;
        const whole = Math.floor(beats);
        const f = Math.min(1, (beats - whole) / 0.08);
        const steps = (whole + 1 - (1 - f) * (1 - f)) / 2;
        for (const p of this.parts) {
            tmp.setFromAxisAngle(Z, -p.fn(steps));
            p.e.setLocalRotation(tmp.mul2(p.rest, tmp));
        }
        const now = new Date();
        const minutes = now.getHours() % 12 * 60 + now.getMinutes() + now.getSeconds() / 60;
        const angles = [minutes / 720 * 360, minutes % 60 / 60 * 360];
        [this.hour, this.minute].forEach((h, i) => {
            if (!h) return;
            tmp.setFromAxisAngle(Z, -angles[i]);
            h.setLocalRotation(tmp);
        });
    }
}
