# Timeline tests

The GitHub Actions **Test / Unit** job runs `npm run test:timeline` after
`npm ci`. This type-checks the Timeline sources covered by the test project
and runs the Node.js tests without a browser or an editor build.

The Anim State Graph regression tests run independently through Mocha and
the existing Playwright E2E suite. The dedicated Timeline browser, performance,
audio and distribution commands below run on demand.

For browser tests, install dependencies and the full Playwright Chromium browser from the editor repository root, then build:

```sh
npm ci
npx playwright install chromium
npm run build
```

The browser tests start Vite on an OS-assigned loopback port. Use the full Chromium channel for WebGL and Web Audio. Installing only the headless shell is insufficient.

| Command                                  | Coverage                                       |
| ---------------------------------------- | ---------------------------------------------- |
| npm run test:timeline                    | Unit tests                                     |
| npm run test:timeline:graph              | Graph editing, history and listener cleanup    |
| npm run test:timeline:graph -- --hidpi   | Graph editing at double pixel density          |
| npm run test:timeline:graph:performance  | 10,000-key sampling and drag drafts in Node.js |
| npm run test:timeline:browser            | Editor and Launcher                            |
| npm run test:timeline:motion             | Anim editing and pose comparisons              |
| npm run test:timeline:sound              | Audio scheduling, switching and playback       |
| npm run test:timeline:sound -- --edit    | Sound Inspector and clip editing               |
| npm run test:timeline:distribution       | Project round trip and standalone animation    |
| npm run test:timeline:sound:distribution | Curves, Anim and Sound in exported projects    |
| npm run test:timeline:performance        | 1, 5 and 10 animated instances                 |

Run timing-sensitive suites separately. Tests generate skinned geometry, animation tracks, PCM pulses and tones in memory. No external sample files are required. The distribution tests leave importable projects in `test-results/timeline/actor-project.zip` and `test-results/timeline/sound-project.zip`. Copy them elsewhere before rerunning if you need to retain them.

Set `TIMELINE_BROWSER_CHANNEL=chrome` to use a locally installed Google Chrome.

The mixed distribution test changes interpolation through the graph UI,
compares six seeks (including a reverse seek) and checks the actor's position
and 23-bone pose in preview, Launcher, a fresh import and the standalone build.
Use `sound-project.zip` for project import. The npm archive is for deployment.

The graph benchmark reports cold compile and cache preparation in milliseconds.
Its median and p95 are calculated across 20 batches of 1,000 seeks, after one
warm-up batch. Each seek samples all nine axes. These numbers exclude rendering.

The benchmark also reports median drag draft creation times for 10,000 keys
over 12 iterations. Diagonal moves include a fixed validation pass for comparison.
The Chromium graph test separately performs a 12-step drag on a 10,000-key
Bezier track, verifies the result and undoes it. Its elapsed time includes
browser automation and the commit. Timings are diagnostic, not pass thresholds.
