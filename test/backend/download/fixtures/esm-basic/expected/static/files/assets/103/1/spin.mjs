import { Script } from 'playcanvas';
import { clamp } from './lib/math.mjs';
import { twice } from 'helpers';
import { length } from 'lib/vec.mjs';

export class Spin extends Script {
    static scriptName = 'spin';

    /**
     * @attribute
     * @range [0, 100]
     */
    speed = 10;

    update(dt) {
        this.entity.rotate(0, clamp(twice(this.speed) * dt, 0, length([1, 1, 1]) * 360), 0);
    }
}
