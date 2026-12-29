import { BooleanInput, LabelGroup, NumericInput, Panel } from '@playcanvas/pcui';

import { TPS } from '../../timeline-runtime/core/timeline';
import type { PlaybackSettings } from '../../timeline-runtime/core/timeline';
import type { EntityInspector } from '../inspector/entity';

// Keep these controls off the Entity observer. They edit the Timeline JSON draft.
export function playbackInspector(edit: (guid: string, settings: PlaybackSettings) => void) {
    const section = new Panel({
        headerText: 'TIMELINE',
        class: 'tl-playback-inspector',
        collapsible: true,
        flex: true,
        hidden: true
    });
    section.content.class.add('pcui-inspector');
    const fps = new NumericInput({ hideSlider: true, step: 1, max: TPS });
    fps.input.setAttribute('aria-label', 'Fps');
    const loop = new BooleanInput();
    loop.dom.setAttribute('role', 'checkbox');
    loop.dom.setAttribute('aria-label', 'Loop');
    section.append(new LabelGroup({ text: 'Fps', field: fps }));
    section.append(new LabelGroup({ text: 'Loop', field: loop }));

    let guid = '';
    let current: PlaybackSettings | undefined;
    let updating = false;
    function display(settings: PlaybackSettings) {
        updating = true;
        current = settings;
        fps.value = settings.fps;
        loop.value = settings.loop;
        loop.dom.setAttribute('aria-checked', String(settings.loop));
        updating = false;
    }
    fps.on('change', (value: number) => {
        if (updating || !current) return;
        if (!Number.isFinite(value) || value <= 0) display(current);
        else if (value !== current.fps) edit(guid, { ...current, fps: value });
    });
    loop.on('change', (value: boolean) => {
        if (!updating && current && current.loop !== value) edit(guid, { ...current, loop: value });
    });
    return {
        link(inspector: EntityInspector, id: string) {
            if (!section.parent) inspector.append(section);
            guid = id;
        },
        unlink() {
            guid = '';
            current = undefined;
            section.hidden = true;
        },
        sync(owner: string, settings: PlaybackSettings, busy: boolean) {
            if (!guid) return;
            section.hidden = guid !== owner;
            section.enabled = !busy;
            if (guid === owner && settings !== current) display(settings);
        },
        destroy: () => section.destroy()
    };
}
