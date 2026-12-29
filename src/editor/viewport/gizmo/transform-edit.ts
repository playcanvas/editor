import { Gizmo, RotateGizmo, TranslateGizmo } from 'playcanvas';
import type { TransformGizmo } from 'playcanvas';

import type { EntityObserver } from '@/editor-api';

export interface TransformEdit {
    move(): void;
    finish(cancelled: boolean): void;
}

// A single-entity editor can claim a drag before the gizmo writes to the scene.
export function createTransformEdit(gizmo: TransformGizmo) {
    const kind = gizmo instanceof TranslateGizmo ? 'position' : gizmo instanceof RotateGizmo ? 'rotation' : 'scale';
    let active: { edit: TransformEdit; controller: AbortController; cancelled: boolean } | undefined;

    function begin(observers: EntityObserver[]) {
        if (observers.length !== 1) return false;

        let claimed: TransformEdit | undefined;
        const cancel = () => {
            if (!active || active.edit !== claimed || active.cancelled) return;
            active.cancelled = true;
            gizmo.fire(Gizmo.EVENT_POINTERUP);
        };

        editor.emit('gizmo:transform:begin', observers[0], kind, cancel, (edit: TransformEdit) => {
            if (!claimed) claimed = edit;
        });
        if (!claimed) return false;

        const controller = new AbortController();
        active = { edit: claimed, controller, cancelled: false };
        const { signal } = controller;
        window.addEventListener(
            'keydown',
            (event) => {
                if (event.key !== 'Escape') return;
                event.preventDefault();
                event.stopImmediatePropagation();
                cancel();
            },
            { capture: true, signal }
        );
        window.addEventListener('pointercancel', cancel, { capture: true, signal });
        window.addEventListener('blur', cancel, { signal });

        return true;
    }

    function move() {
        if (!active) return false;
        active.edit.move();
        return true;
    }

    function end() {
        if (!active) return false;
        const { edit, controller, cancelled } = active;
        active = undefined;
        try {
            controller.abort();
            edit.finish(cancelled);
        } finally {
            editor.call('viewport:pick:state', true);
            editor.emit('gizmo:transform:drag', false);
            editor.call('viewport:render');
        }
        return true;
    }

    return { begin, move, end };
}
