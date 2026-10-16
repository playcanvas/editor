import { Script } from '../../playcanvas-stable.min.mjs';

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
class Loose extends Script {
    constructor(...args){
        super(...args), /**
     * @attribute
     * @type {number
     */ _define_property(this, "amount", 1);
    }
}
_define_property(Loose, "scriptName", 'loose');

export { Loose };
