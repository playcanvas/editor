import { expect } from 'chai';
import { describe, it } from 'mocha';

import { downloadJob } from '../../../../src/backend/download/job';
import type { ExportInput } from '../../../../src/backend/download/types';

const INPUT = {
    project: { id: 7, name: 'Demo', settings: {} },
    scenes: [],
    assets: {},
    files: {},
    statics: {},
    thumbs: null,
    options: { name: 'Demo', engineVersion: '', optimizeSceneFormat: false }
} as ExportInput;

describe('local download job', () => {
    it('settles an export error into its message, which crosses the job worker', async () => {
        expect(await downloadJob(structuredClone(INPUT), null)).to.deep.equal({ error: 'No scenes found' });
    });

    it('still rejects any other error, so it ends as Could not export', async () => {
        const input = { ...structuredClone(INPUT), scenes: undefined } as unknown as ExportInput;
        const [err] = await downloadJob(input, null).then(
            () => [null],
            (e: unknown) => [e]
        );
        expect(err).to.be.instanceOf(TypeError);
    });
});
