export function bubbleTimeline() {
    const bubble = editor.call(
        'guide:bubble',
        'Timeline',
        'Use the <strong>Timeline</strong> to animate Entities and preview the result in the <strong>Viewport</strong>.<br/><br/>Expand the Timeline, select an Entity in the <strong>Hierarchy</strong> and click <span class="font-icon">&#57632;</span> <strong>Add instance</strong>. Move the playhead and click the key icon to add a <strong>keyframe</strong>. Select a keyframe to edit it in the <strong>Inspector</strong>.',
        '65%',
        16,
        'bottom-right',
        document.getElementById('layout-timeline')
    );
    // The panel DOM is a native parent, so PCUI cannot detach the marker itself.
    const marker = bubble.dom;
    bubble.once('destroy', () => marker.remove());
    return bubble;
}
