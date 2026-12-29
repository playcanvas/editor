# Timeline runtime

The [Timeline editor](../editor/timeline/README.md), Launcher, and exported
projects share the same clock, channel evaluation, and PlayCanvas bindings.
The runtime reads one JSON document per Timeline entity. It resolves scene
targets by GUID and uses their existing Anim and Sound components.

Playback has been tested in the local Launcher and standalone builds in
Chromium on Windows. Physical WebXR devices remain unverified. See the
[editor compatibility notes](../editor/timeline/README.md#tested-environments-and-limits)
for project import and backend requirements.

The runtime rejects targets that are the Timeline entity or its ancestors.
It also stops the Timeline that closes a cycle between active Timelines,
including cycles through an ancestor. This prevents disabling a target from
repeatedly stopping and restarting its own controller.

## Control playback

The editor attaches the `timelineGroup` script to the Timeline entity. Its
`timeline` attribute references a JSON asset. A valid, non-empty timeline
starts automatically when the script initializes.

From another PlayCanvas script, use a reference to the Timeline entity after
initialization. For example, to display the pose one second into playback:

```js
const group = timelineEntity.script.timelineGroup;
const data = group.timeline.resource;
const tick = Math.min(data.startTick + data.ticksPerSecond, data.endTick);
group.seek(tick);
```

| Method       | Effect                                                                                  |
| ------------ | --------------------------------------------------------------------------------------- |
| `play()`     | Resume at the current tick. At the end, restart at `startTick`.                         |
| `pause()`    | Pause the clock and silence scheduled audio while retaining the pose.                   |
| `seek(tick)` | Pause and sample an absolute tick. Call `play()` to continue.                           |
| `stop()`     | Reset to `startTick`, release playback resources, and restore the captured scene state. |

Disabling the script or its entity stops playback. Re-enabling starts it again.
To inspect the first pose while paused, call `seek(data.startTick)`.
Asset preparation can complete asynchronously. If the browser suspends audio,
visual playback continues. Once PlayCanvas unlocks audio, playback joins at
the current time without replaying earlier sounds.

## JSON document

This example moves a target from local X = 0 to X = 4 over two seconds.
Replace the example GUIDs with the scene entity GUIDs before using it in a project.

```json
{
    "schemaType": "timeline",
    "schemaVersion": 1,
    "ownerGuid": "11111111-1111-4111-8111-111111111111",
    "ticksPerSecond": 240000,
    "startTick": 0,
    "endTick": 480000,
    "fps": 30,
    "loop": false,
    "instances": [
        {
            "targetGuid": "22222222-2222-4222-8222-222222222222",
            "keys": [
                { "tick": 0, "transform": { "position": { "x": 0 } } },
                { "tick": 480000, "transform": { "position": { "x": 4 } } }
            ]
        }
    ]
}
```

[parseDocument](core/document.ts) validates the document and compiles each
instance. Scene and asset availability are checked separately at binding time.

- Use `schemaType: "timeline"`, `schemaVersion: 1`, and `ticksPerSecond: 240000`.
  All ticks are nonnegative safe integers. Convert seconds with
  `Math.round(seconds * ticksPerSecond)`.
- `ownerGuid` identifies the Timeline entity. Each instance has a unique
  `targetGuid`, an optional `name` of up to 100 characters, and a `keys` array.
  Names are descriptive and do not determine bindings.
- `startTick` must precede `endTick`. Keys use absolute time even when the
  playback range starts after zero. Each instance accepts up to 10,000 keys
  in strictly increasing tick order. Combine channels that share a tick.
- `fps` defaults to 30 and must be positive and at most 240000. It controls
  frame sampling. `loop` defaults to false. Looping wraps at the end of the
  range. Non-looping playback pauses at `endTick` and samples the final pose.

## Key channels

Each key requires a `tick` and at least one of `transform`, `anim`, or `sound`.
The following key can be inserted between the two keys above if the target
has the corresponding components and assets:

```json
{
    "tick": 240000,
    "transform": { "enabled": true, "position": { "x": 2 } },
    "anim": { "layer": "Base", "state": "Move", "clipInTick": 0, "speed": 1, "loop": true },
    "sound": { "slot": "Effect", "durationTick": 120000, "volume": 0.8, "fadeOutTick": 12000 }
}
```

### Transform

Use a non-empty object containing any of `enabled`, `position`, `rotation`,
and `scale`. Vectors contain one or more finite `x`, `y`, or `z` values.
When a key specifies only some rotation axes, the editor saves the authored
local Euler angles as `rotationBase` (an object with `x`, `y`, and `z`) on that
instance. This preserves the Euler representation across quaternion conversion.
Save again after editing the scene's base rotation. Older documents without
this optional field use the engine's Euler representation until saved again.

Local numeric axes default to linear interpolation between their own keys and use the
captured baseline outside that interval. Euler rotation values are in degrees
and preserve signed turns, so 0 to 720 describes two full rotations.

Optional `transform.curves` mirrors the vector and axis names. For example,
`{"position":{"x":{"mode":"constant"}}}` holds the previous X until this key.
For `{"mode":"oscillator","waveform":"sine","scale":1,"freq":1,"offset":0}`, add
`scale * wave(freq * (elapsedSeconds - offset))` to linear interpolation. Elapsed time
starts at the preceding sample on this axis. Offset is a signed time in seconds
(default zero) and affects only the wave. Waveforms are `sine`, `square`,
`triangle`, `sawtooth`, `noise` and `bounce`. Scale and Bezier slopes must fit in a finite
32-bit float. Frequency must be in (0, 120000] Hz (at least two ticks per
cycle), and absolute offset cannot exceed Number.MAX_SAFE_INTEGER / 240000
seconds. Noise holds a deterministic value for each cycle and uses
a required integer `seed` (initially zero in the editor). Noise rejects `offset`.
All waveforms except Bounce accept an optional
`"envelope":{"attack":0.25,"decay":0.25,"sustain":0.25,"sustainLevel":0.5,"release":0.25}`.
Gain multiplies only the displacement. The envelope loops at the sum of the four
nonnegative durations in seconds, independent of waveform frequency and offset.
Each loop ramps from zero to one, falls to `sustainLevel` (0 to 1), holds for
`sustain` seconds and falls to zero. Zero-length stages are skipped. A zero
period yields zero gain. Key spacing does not rescale the loop.

Bounce uses `{"mode":"oscillator","waveform":"bounce","scale":1,"freq":1,"decay":0.5}`.
It requires `decay` in [0, 1] and rejects both `offset` and `seed`. For cycle index
`n` (starting at zero) and fractional phase `p`, the displacement from the linear
value is `scale * 4 * p * (1 - p) * (1 - decay) ** n`.
Exact key times always use the recorded values. The outgoing tangent into
a Bezier interval uses the slope to its next point, just like Linear.

For `bezier`, use the earlier point’s `out` and the later point’s `in`. Each
handle has a time fraction `weight` in (0, 0.5] and a `slope` in units per second.
A missing handle uses one third of the interval. With `handles: "aligned"`
(the default), it inherits the opposite handle's slope on the same key
when available. Otherwise it uses the interval's secant slope, as it always
does with `handles: "free"`. Explicit handles take precedence.

Use only axes with a numeric value on that key. Omit empty groups and
curves. Missing modes default to linear. The later key selects the mode
for each incoming segment. Keys without a value on that axis are skipped.
For a Bezier segment following a Linear or Constant point, the automatic
outgoing handle spans one third of the interval. Linear uses the slope to
the next sample and Constant uses zero slope.

`enabled` is a stepped boolean. If the first Transform or Anim key occurs
after tick zero, the target is disabled until that key. Sound-only keys do
not affect this visibility rule.

### Anim

The five fields shown above are required. The runtime looks up the state on
a single-layer Anim State Graph and resolves the assigned animation asset.
Tracks must be event-free. The root bone must be the target or a descendant.
Only graph channels targeting `localPosition`, `localRotation` or `localScale`
on descendants of the root bone are supported. Each path segment below the
root must match exactly one child. Within a track, distinct bones along those
paths must have unique names, even across different branches.

Only an Anim key starts a new animation interval. If the first Anim key is
delayed, the graph must provide one unconditional transition from START.
`clipInTick` sets the source offset and `speed` must be positive. The clip's
`loop` flag controls source repetition. A non-looping clip holds its last
pose until the next Anim key or the end of playback.

### Sound

Each key can contain one sound object. Set `slot` to a Sound slot name and
`durationTick` to a positive duration on the timeline. The slot must have an
audio asset and Auto Play must be off. A sound must start before `endTick`.

| Optional field              | Meaning                                                             |
| --------------------------- | ------------------------------------------------------------------- |
| `clipInTick`                | Source offset from the slot's start, default 0.                     |
| `pitch`                     | Positive multiplier applied to component and slot pitch, default 1. |
| `loop`                      | Override the slot's loop setting within the scheduled duration.     |
| `volume`                    | Gain from 0 to 1, default 1.                                        |
| `pan`                       | Stereo pan from -1 to 1. Omit for positional sound.                 |
| `fadeInTick`, `fadeOutTick` | Linear fades. Their sum must not exceed `durationTick`.             |

The playback rate is `component.pitch * slot.pitch * (clip.pitch ?? 1)`.
Changing it affects both playback speed and pitch. The scheduled
`durationTick` stays fixed.

Overlapping clips on the same slot require the slot's overlap option.
Only one Timeline at a time can control a given slot on an entity, even
when overlap is enabled. Each Timeline audio scheduler allows up to 512
voices at once, including sources scheduled to start later. Scheduling
another voice at that limit raises an error.

Positional playback uses the viewport camera in preview and an active
AudioListener in the running scene.

## Build and test

Keep [core/](core/) independent of the Editor, DOM and engine.

- [core/document.ts](core/document.ts) validates the JSON document and checks
  that target GUIDs are unique within it.
- [core/timeline.ts](core/timeline.ts) implements the clock, key lookup and channel evaluation.
- [core/interpolation.ts](core/interpolation.ts) evaluates Bezier curves and
  Oscillator waveforms, including Bounce and envelope modulation.
- [core/sound.ts](core/sound.ts) calculates clip timing, playback rate from
  pitch, and fade gain.
- [playcanvas/binding.ts](playcanvas/binding.ts) coordinates playback and
  restoration. [motion.ts](playcanvas/motion.ts) binds animation channels.
  [sound.ts](playcanvas/sound.ts) schedules and releases audio nodes.
- [vite.config.mjs](../../vite.config.mjs) bundles the binding entry as
  `TimelineCore` and appends [timeline-group.mjs](playcanvas/timeline-group.mjs) to produce
  `dist/js/timeline-group.mjs`. The host supplies `playcanvas`. Rebuild the
  editor and save the timeline to update the script asset in a project.

Run `npm run test:timeline` for core and binding tests. After `npm run build`,
run `npm run test:timeline:distribution` and
`npm run test:timeline:sound:distribution` to compare Launcher playback with
reimported and exported projects. See the [test guide](../../test/timeline/README.md)
for setup and additional suites.
