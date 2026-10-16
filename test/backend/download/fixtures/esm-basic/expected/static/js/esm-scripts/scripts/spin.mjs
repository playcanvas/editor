import { Script } from '../../playcanvas-stable.min.mjs';
import { clamp } from './lib/math.mjs';
import { twice } from './util/helpers.mjs';
import { length } from './lib/vec.mjs';

function _define_property(obj, key, value) {
    if (key in obj) {
        Object.defineProperty(obj, key, {
            value: value,
            enumerable: true,
            configurable: true,
            writable: true
        });
    } else {
        obj[key] = value;
    }
    return obj;
}
class Spin extends Script {
    update(dt) {
        this.entity.rotate(0, clamp(twice(this.speed) * dt, 0, length([
            1,
            1,
            1
        ]) * 360), 0);
    }
    constructor(...args){
        super(...args), /**
     * @attribute
     * @range [0, 100]
     */ _define_property(this, "speed", 10);
    }
}
_define_property(Spin, "scriptName", 'spin');

export { Spin };
