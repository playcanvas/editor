import { Observer } from '@playcanvas/observer';
import { expect } from 'chai';
import { afterEach, beforeEach, describe, it } from 'mocha';

import { migrateProjectSettings, migrateScene } from '../../../src/common/migrate';
import { trackMigration } from '../../../src/common/migration-metrics';

describe('trackMigration', () => {
    const g = globalThis as Record<string, unknown>;
    let names: string[];

    beforeEach(() => {
        names = [];
        g.metrics = { increment: ({ metricsName }: { metricsName: string }) => names.push(metricsName) };
    });

    afterEach(() => {
        delete g.metrics;
    });

    it('counts a migration that adds or changes a value', () => {
        const doc = new Observer({ a: 1, nested: { b: 1 } });
        const tracked = trackMigration('test.write', doc);
        doc.set('nested.b', 2);
        tracked();
        expect(names).to.deep.equal(['editor.migrate.test.write']);
    });

    it('ignores a migration that only removes fields or changes nothing', () => {
        const doc = new Observer({ a: 1, legacy: true });
        const tracked = trackMigration('test.unset', doc);
        doc.unset('legacy');
        doc.set('a', 1);
        tracked();
        expect(names).to.deep.equal([]);
    });

    it('reports each kind once per page load', () => {
        for (let i = 0; i < 2; i++) {
            const doc = new Observer({});
            const tracked = trackMigration('test.once', doc);
            doc.set('a', i);
            tracked();
        }
        expect(names).to.deep.equal(['editor.migrate.test.once']);
    });

    it('does nothing without metrics', () => {
        delete g.metrics;
        const doc = new Observer({});
        const tracked = trackMigration('test.off', doc);
        doc.set('a', 1);
        tracked();
        expect(names).to.deep.equal([]);
    });

    describe('parity', () => {
        const parity = () => names.filter((n) => n.startsWith('editor.migrate.parity.'));

        it('counts a match when the shared migration writes the same', () => {
            const doc = new Observer({ type: 'script', data: {}, i18n: {} });
            const tracked = trackMigration('asset.script', doc);
            doc.set('data.loadingType', 0);
            tracked();
            expect(parity()).to.deep.equal(['editor.migrate.parity.match.asset.script']);
        });

        it('counts a mismatch with the first path that differs', () => {
            const doc = new Observer({ type: 'font', data: {}, i18n: {} });
            const tracked = trackMigration('asset.font', doc);
            doc.set('data.intensity', 1);
            tracked();
            expect(parity()).to.deep.equal(['editor.migrate.parity.mismatch.asset.font.data.intensity']);
        });

        it('counts a mismatch when only the shared migration writes', () => {
            const doc = new Observer({ type: 'cubemap', data: {} });
            const tracked = trackMigration('asset.cubemap', doc);
            tracked();
            expect(parity()).to.deep.equal(['editor.migrate.parity.mismatch.asset.cubemap.i18n']);
        });

        it('ignores fields the editor only drops locally', () => {
            const doc = new Observer({ type: 'json', data: {}, legacy: true });
            const tracked = trackMigration('asset.json', doc);
            doc.set('i18n', {});
            doc.unset('legacy');
            tracked();
            expect(parity()).to.deep.equal(['editor.migrate.parity.match.asset.json']);
        });

        it('ignores the root id, which changes while a new asset loads', () => {
            const doc = new Observer({ id: 1, type: 'text', data: {} });
            const tracked = trackMigration('asset.text', doc);
            doc.set('i18n', {});
            doc.set('id', 2);
            tracked();
            expect(parity()).to.deep.equal(['editor.migrate.parity.match.asset.text']);
        });

        describe('with the stored document', () => {
            // project settings the shared migration leaves alone, with an editor default for useKeyboard
            const settings = () => {
                const { schema_version: _, ...doc } = migrateProjectSettings({ useKeyboard: false }).doc;
                const { useKeyboard: __, ...stored } = doc;
                return { doc, stored };
            };

            it('migrates the stored fields, not the editor defaults', () => {
                const { doc, stored } = settings();
                const observer = new Observer(doc);
                const tracked = trackMigration('settings.project', observer, stored);

                // the editor syncs what its migration writes back into the stored settings
                observer.set('useKeyboard', true);
                stored.useKeyboard = true;
                tracked();
                expect(parity()).to.deep.equal(['editor.migrate.parity.match.settings.project']);
            });

            it('counts the editor defaults as stored without it', () => {
                const { doc } = settings();
                const observer = new Observer(doc);
                const tracked = trackMigration('settings.project', observer);
                observer.set('useKeyboard', true);
                tracked();
                expect(parity()).to.deep.equal(['editor.migrate.parity.mismatch.settings.project.useKeyboard']);
            });
        });

        it('skips documents neither migration touches', () => {
            const doc = new Observer({ type: 'html', data: {}, i18n: {} });
            const tracked = trackMigration('asset.html', doc);
            tracked();
            expect(parity()).to.deep.equal([]);
        });

        describe('with a stored entity', () => {
            // a light the shared migration leaves alone, as the editor holds it with its defaults
            const light = () => {
                const { entities } = migrateScene({ entities: { e: { name: 'e', components: { light: {} } } } }).doc;
                const doc = entities.e as { components: { light: Record<string, unknown> } };
                const { penumbraFalloff: _, ...stored } = doc.components.light;
                return { doc, stored: { ...doc, components: { light: stored } } };
            };

            it('counts a match when the editor default is what the backend writes', () => {
                const { doc, stored } = light();
                const tracked = trackMigration('entity', new Observer(doc), stored);
                tracked();
                expect(parity()).to.deep.equal(['editor.migrate.parity.match.entity']);
            });

            it('counts a mismatch when the editor default differs', () => {
                const { doc, stored } = light();
                doc.components.light.penumbraFalloff = 2;
                const tracked = trackMigration('entity', new Observer(doc), stored);
                tracked();
                expect(parity()).to.deep.equal([
                    'editor.migrate.parity.mismatch.entity.components.light.penumbraFalloff'
                ]);
            });
        });
    });
});
