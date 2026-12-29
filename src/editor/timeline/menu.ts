import { COMPONENT_LOGOS } from '@/core/constants';
import { config } from '@/editor/config';
import type { EntityObserver } from '@/editor-api';

type NewEntityItem = {
    text: string;
    icon?: string;
    onSelect?: () => void;
};

export function addTimelineMenuItem(items: NewEntityItem[], getParent: () => EntityObserver) {
    if (!config.features?.timeline) return;

    // The parent is the selection when the context menu opens, not when it is built.
    const particle = items.findIndex((item) => item.icon === COMPONENT_LOGOS.particlesystem);
    items.splice(particle < 0 ? items.length : particle + 1, 0, {
        text: 'Timeline',
        icon: COMPONENT_LOGOS.script,
        onSelect: () => editor.emit('timeline:create', getParent())
    });
}
