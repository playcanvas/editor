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
class Lazy extends Script {
    constructor(...args){
        super(...args), /** @attribute */ _define_property(this, "label", 'later');
    }
}
_define_property(Lazy, "scriptName", 'lazy');

export { Lazy };
