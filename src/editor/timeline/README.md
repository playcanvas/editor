# Timeline editor

Timeline lets you animate scene entities, switch Anim states, and schedule Sound
slots on a shared time axis. Each Timeline entity owns a JSON asset. Each row
(an **instance**) targets one other scene entity by GUID.

A Timeline cannot target itself or its ancestors. If reparenting makes a
target an ancestor, preview stops and saving is blocked until you rebind
or remove the row, or move the Timeline out of that hierarchy.

See the [runtime guide](../../timeline-runtime/README.md) for the document
format, sampling rules, and playback API. Preview and Save support per-axis
curves loaded from JSON. Using Add key again at the same tick keeps those
curves. Turning off Transform removes them along with the transform values
and preserves any Anim or Sound data.

Previous key, Next key and Add key select the target entity and scroll the
Inspector to TIMELINE, even when the Graph Editor is closed.
Clearing the key selection or selecting another entity returns the Inspector
to the top.

## Transform graph

Select one key with Transform enabled. Click **OPEN GRAPH EDITOR** below
Scale in the Timeline inspector. The Graph Editor replaces Hierarchy until
you close it. Projects and Chat stay above the full viewport canvas.
Choose an axis to see all keys with a value on that axis. Click any point to
inspect it (B) and its preceding point (A). Click a Timeline key on the same
instance or use Previous key and Next key to center the graph playhead and
scroll the Inspector to TIMELINE. This also works for keys with only Sound or Anim.
Missing axis values are skipped. Choose Linear, Constant, Bezier or Oscillator for the
incoming segment at B. Linear and Constant discard stored tangents on that axis.
When the next segment is Bezier, the automatic outgoing handle follows the
line to the next point for Linear and stays horizontal for Constant.

Select Oscillator and right-click the point to edit Waveform, Scale,
Freq (Hz) and Offset (s). Positive offsets delay the wave and negative offsets
advance it. Noise replaces Offset with an integer Seed. Set different seeds
on each axis for independent motion. The curve previews each
change. Apply commits a single undo step.
Cancel, Escape or the close button discards the preview.

While the dialog is open, switching waveforms preserves three sets of controls.
Sine, Square, Triangle and Sawtooth share Scale, Freq and Offset. Noise keeps
its own Scale, Freq and Seed (initially 0.1, 100 Hz and 0). Bounce keeps its
own Scale, Freq and Decay. The periodic waves and Noise share one Envelope
checkbox and the same envelope values. Bounce has no Envelope controls.

Enable Envelope to shape the displacement.
Attack (0.25 s) rises to full strength. Decay (0.25 s) falls to Sustain level
(0.5), which holds for Sustain (0.25 s). Release (0.25 s) fades to zero.
The four times add up to one independent loop, starting at the preceding
axis sample. Changing Freq or Offset affects only the waveform. Zero-duration
stages are skipped. Four zero times mute the displacement while keeping the
linear baseline. Disable Envelope to remove it from the curve.

Bounce starts at Scale 1 and 1 Hz. Decay replaces Offset and controls the fraction
of height lost on each landing. The default of 0.5 halves each successive bounce.
Use 0 for constant height or 1 for a single bounce. Negative Scale reverses the direction.
When a pixel spans a full waveform or envelope cycle, the graph shows an
estimated amplitude range. Zoom in to inspect individual cycles.
An Oscillator point uses the same outgoing slope as Linear into Bezier.

Drag a point horizontally to move its entire key on the frame grid, including
Anim and Sound, or vertically to edit only this axis. Hold Shift to constrain
the direction. Ctrl-click points to move them together. While the graph is
open, the Timeline and graph share the same selection on one instance.
The inspector edits the active key. Delete removes the entire selection.
Click empty graph space or switch axes to keep only the active key.
Focusing the graph selects whole keys even when you arrived from a Sound clip.
A move that collides with another key or crosses a transform
is rejected. Press Escape during a drag to cancel it.

Bezier points have incoming and outgoing handles. The outer
handles use the adjacent intervals on this axis. At the ends of a track,
they use the closest interval as a time reference, or one second for a single point. Right-click
an endpoint for **Aligned** (the default) or **Free**. Aligned tangents share
a slope, so dragging can also change the neighboring segment. Their lengths
are independent and limited to half of each interval. Each committed drag
is one undo step. Use Timeline Save to persist the changes.

Use the wheel to zoom both axes at the pointer, or Shift + wheel to zoom
only the time axis. Each axis selects its own tick interval, so cells can be rectangular.
Shift zoom keeps the value ticks fixed. Scroll horizontally or use Ctrl + wheel to pan in time.
Drag with the middle mouse button to pan both axes. The graph opens with the playhead centered at a fixed scale of 50 CSS pixels per second and 20 per value unit. Saving keeps the graph open. Changing axes or keys, editing and
resizing preserve the scale. During playback the graph scrolls horizontally to keep the playhead centered.
Pause to resume manual navigation. Close with the back button or select another
inspector target to return to the scene. View navigation does not change
the saved timeline.

## Tested environments and limits

The local Editor and Launcher have been tested in Chromium on Windows,
including project ZIP export and reimport, and playback in standalone builds.
Hosted Editor deployments, concurrent editing by multiple users, and playback
on physical WebXR devices remain unverified.

Enabling the feature on another backend requires more than the feature flag.
Serve the runtime bundle and provide the same conditional asset writes,
shared asset checks, JSON cleanup on entity deletion, and restoration on
undo as the [local backend](../../backend/timeline-assets.ts). Save conflict
checks alone do not establish that concurrent edits are safe.

## Create a two-second animation

1. In **Hierarchy**, right-click the desired parent and choose **New Entity → Timeline**.
   The editor creates a Timeline entity and an empty JSON asset. Select the
   Timeline entity and expand the **Timeline** panel if it is collapsed.
2. Set **Start (s)** to `0` and **End (s)** to `2`. Set **Fps** and **Loop**
   in the Timeline entity's Inspector.
3. Select a visible entity such as a box in Hierarchy. In the Timeline header,
   click **Add instance**. If the row is empty, drag an entity from Hierarchy
   onto its label. Adding a row creates no keys.
4. Set **Time (s)** to `0` and click **Add key**. Select the key and set
   **Position X** to `0` in the Inspector's **Timeline** section.
5. Add a key at `2` seconds. Select it and set **Position X** to `4` in the
   same section. Seek to `1` second. The box should now be at local X = 2.
6. Jump to the start and press **Play**. Click **Save** in the panel header,
   then **Launch** to run the saved timeline in the scene.

Select another Timeline entity in Hierarchy to switch documents. Selecting a
key selects its target in Hierarchy and brings the Timeline Inspector into view.
The ordinary Entity fields show the scene's authored values. Use the Timeline
fields or the viewport gizmo on a selected transform key to edit the animation.

## Editing controls

| Action               | Gesture                                                                                                                                        |
| -------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| Reorder instances    | Drag a row label vertically.                                                                                                                   |
| Rebind a row         | Drop a different Hierarchy entity on its label.                                                                                                |
| Select multiple keys | Ctrl-click or Cmd-click keys, or drag a rectangle across rows.                                                                                 |
| Change timing        | Drag selected keys horizontally. Drag the body of an instance away from its keys to shift the whole row.                                       |
| Delete               | Use **Delete key** or press Delete with the track focused. Deleting a selected sound clip preserves other channels at that time.               |
| Navigate             | Use the start, previous key, play/pause, next key, and end controls.                                                                           |
| Pan and zoom         | Scroll horizontally or use Ctrl + vertical wheel to pan. Use Shift + vertical wheel to zoom. Double-click the ruler to fit the playback range. |

### Add animation or sound

Add an Anim or Sound component to the target entity first. Expand its row to
see the clip lanes. A key can combine Transform, Anim, and Sound. Use the
corresponding checkboxes in the Timeline Inspector to edit channels separately.

- **Anim** requires a single-layer state graph and assigned animation assets.
  Select a state and set its source offset, speed, and loop behavior. The next
  Anim key ends the current interval. Transform-only keys do not restart it.
- **Sound** uses a named slot with **Auto Play** disabled. Double-click the
  sound lane to add a clip. Drag its body to move it or an edge to trim it.
  Enable **Audio preview** to hear clips during editor playback. Pan is available
  only for non-positional sound. **Pitch** multiplies the component and slot
  pitch values, changing playback rate and pitch together. It defaults to 1.

## Preview and persistence

Preview applies changes to viewport entities. Collapsing the panel stops the
preview and restores the scene. Disabling the Timeline entity or an ancestor
also suspends its effect. Save edits explicitly before testing in Launch.

New assets use `timeline.json`, then `timeline-1.json`, `timeline-2.json`, and
so on. The editor also creates or updates the shared `timeline-group.mjs`
script asset and binds its `timeline` attribute to the JSON asset.

The local backend checks for other Timeline bindings in scenes and templates
before updating a JSON asset. References in custom script attributes prevent
automatic deletion, but they do not prevent updates. A custom script that
references the same asset will see the new data the next time it loads it.
Use a separate copy if the script needs a fixed snapshot.

Every Timeline save rewrites the shared script in place, even when the bundle
is unchanged. This preserves the asset ID and affects all Timelines in the
project. Keep custom code in a separate script. Edits to the generated body
will be lost, and saving from an older editor can downgrade the runtime.

The existing `timelineGroup` script must be named `timeline-group.mjs`.
Removing the generated comment does not prevent overwrites. If a scene
conflict is detected after the shared runtime is updated, the runtime stays
updated while the editor attempts to restore the Timeline JSON and binding.

If a save reports a changed binding or asset, check the current scene and
asset before reloading. **Reload** can discard unsaved edits. **Recover draft**
appears when an unfinished edit is available for the scene. Drafts use session
storage with an in-memory fallback. A recovered draft whose saved baseline no
longer matches can be saved as a new Timeline.

## Contributor guide

The [local editor configuration](../../backend/editor-config.ts) enables
`config.features.timeline`. The panel and creation menu require this flag.
The editor build must also serve the runtime bundle at `js/timeline-group.mjs`.

| Change                                        | Start here                                                                                                                                               |
| --------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Panel state, selection, history, transport    | [panel.ts](panel.ts)                                                                                                                                     |
| Controls, tooltips, row layout and reordering | [panel-controls.ts](panel-controls.ts), [lanes.ts](lanes.ts)                                                                                             |
| Canvas drawing, hit testing and key movement  | [strip.ts](strip.ts), [key-selection.ts](key-selection.ts)                                                                                               |
| Inspector and gizmo edits                     | [playback-inspector.ts](playback-inspector.ts), [key-inspector.ts](key-inspector.ts), [key-transform.ts](key-transform.ts)                               |
| Transform graph                               | [graph/view.ts](graph/view.ts), [graph/canvas.ts](graph/canvas.ts), [graph/edit.ts](graph/edit.ts)                                                       |
| Graph grid and icon                           | [graph/grid.ts](graph/grid.ts), [graph/icon.ts](graph/icon.ts)                                                                                           |
| Oscillator dialog and waveform drawing        | [graph/oscillator.ts](graph/oscillator.ts), [graph/wave.ts](graph/wave.ts)                                                                               |
| Anim and Sound editing                        | [anim-inspector.ts](anim-inspector.ts), [sound-inspector.ts](sound-inspector.ts), [sound-gestures.ts](sound-gestures.ts), [sound-edit.ts](sound-edit.ts) |
| Sound drawing and waveform loading            | [sound-strip.ts](sound-strip.ts), [waveform.ts](waveform.ts)                                                                                             |
| Preview, owner lifecycle and asset I/O        | [preview.ts](preview.ts), [owner.ts](owner.ts), [adapter.ts](adapter.ts), [drafts.ts](drafts.ts)                                                         |

Keep a drag transient until commit so that one edit produces one history entry.
Preview must leave scene observers unchanged. Put timing and interpolation
changes in the shared runtime so that preview and exported projects agree.

From the repository root, run `npm run build`, `npm run test:timeline` and
`npm run test:timeline:browser`. For Graph Editor changes, run these checks separately.

- `npm run test:timeline:graph` checks editing and continuous playback on a
  10,000-key track. It verifies that playback advances without updating the
  axis list or interpolation menu on each frame.
- `npm run test:timeline:graph -- --hidpi` repeats the browser checks at twice
  the pixel density.
- `npm run test:timeline:graph:performance` benchmarks sampling and drag draft
  creation in Node.js.

See the [test guide](../../../test/timeline/README.md) for browser setup,
media tests and project round trips.
