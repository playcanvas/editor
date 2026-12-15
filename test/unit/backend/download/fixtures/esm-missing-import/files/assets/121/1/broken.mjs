import { Script } from 'playcanvas';
import { nope } from './nope.mjs';

export class Broken extends Script {
    static scriptName = 'broken';

    update() {
        nope();
    }
}
