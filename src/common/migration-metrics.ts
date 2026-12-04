import type { Observer } from '@playcanvas/observer';

import { migrateAsset, migrateProjectSettings, migrateScene } from './migrate';
import type { MigrationDocument } from './migrate';
import { deepEqual } from './utils';

// a page load reports each kind once, after which its documents are no longer compared
const reported = new Set<string>();

// a page load reports each parity outcome once, so the counts stay per load as above
const compared = new Set<string>();

// documents of one kind compared per page load, so large scenes stay cheap to open
const PARITY_MAX = 200;

// mismatch paths are kept short so the metric names stay few
const PATH_DEPTH = 3;

const checked = new Map<string, number>();

type Doc = MigrationDocument;

const object = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

type Shape = { [k: string]: Shape | true };

/**
 * The keys a stored document has, nested, kept as the document itself can change while the
 * migration runs.
 *
 * @param doc - The stored document.
 * @returns Its shape.
 */
const shape = (doc: Record<string, unknown>): Shape =>
    Object.fromEntries(Object.entries(doc).map(([k, v]) => [k, object(v) ? shape(v) : true]));

/**
 * The part of a document that is stored, without the defaults the editor fills in.
 *
 * @param doc - The document.
 * @param stored - The shape of the stored document.
 * @returns The stored part.
 */
const pick = (doc: Record<string, unknown>, stored: Shape): Doc =>
    Object.fromEntries(
        Object.keys(stored)
            .filter((k) => Object.hasOwn(doc, k))
            .map((k) => {
                const s = stored[k];
                return [k, s !== true && object(doc[k]) ? pick(doc[k], s) : doc[k]];
            })
    );

/**
 * Fills in the values a migrated document lacks, nested, as the editor layers its defaults.
 *
 * @param doc - The migrated document, changed in place.
 * @param defaults - The document with the editor defaults.
 * @returns The filled document.
 */
const fill = (doc: Record<string, unknown>, defaults: Record<string, unknown>) => {
    for (const k of Object.keys(defaults)) {
        if (!Object.hasOwn(doc, k)) {
            doc[k] = defaults[k];
        } else if (object(doc[k]) && object(defaults[k])) {
            fill(doc[k], defaults[k]);
        }
    }
    return doc;
};

/**
 * Whether `after` adds or changes a value of `before`. Removals don't count, as some
 * migrations drop fields locally on every load.
 *
 * @param before - The document before.
 * @param after - The document after.
 * @returns True when something was written.
 */
const wrote = (before: unknown, after: unknown) => {
    if (object(before) && object(after)) {
        return Object.keys(after).some((k) => !Object.hasOwn(before, k) || wrote(before[k], after[k]));
    }
    return !deepEqual(before, after);
};

/**
 * The first path where the editor's migration and the shared one disagree on a value either of
 * them adds or changes. A field the editor drops locally is not a disagreement.
 *
 * @param before - The document before either migration.
 * @param editor - The document after the editor's migration.
 * @param shared - The document after the shared migration.
 * @param path - The path so far.
 * @returns The path, or null when they agree.
 */
const drift = (before: unknown, editor: unknown, shared: unknown, path: string[] = []): string[] | null => {
    if (object(editor) && object(shared)) {
        const b = object(before) ? before : {};
        for (const k of new Set([...Object.keys(editor), ...Object.keys(shared)])) {
            // neither migration touches the root id, which changes while a new asset loads
            if ((k === 'schema_version' || k === 'id') && !path.length) {
                continue;
            }

            // the editor unsets some legacy fields locally that the shared migration keeps
            if (!Object.hasOwn(editor, k) && Object.hasOwn(shared, k) && deepEqual(b[k], shared[k])) {
                continue;
            }
            const found = drift(b[k], editor[k], shared[k], [...path, k]);
            if (found) {
                return found;
            }
        }
        return null;
    }
    return deepEqual(editor, shared) ? null : path;
};

/**
 * Runs the shared migration that matches an editor migration kind.
 *
 * @param kind - The editor migration kind.
 * @param doc - The document before migrating.
 * @returns The migrated document, or null when no shared migration covers the kind.
 */
const runShared = (kind: string, doc: Doc) => {
    if (kind.startsWith('asset.')) {
        return migrateAsset(doc).doc;
    }
    if (kind === 'entity') {
        return migrateScene({ entities: { e: doc } }).doc.entities.e as Doc;
    }
    if (kind === 'settings.scene') {
        return migrateScene({ settings: doc }).doc.settings as Doc;
    }
    if (kind === 'settings.project') {
        return migrateProjectSettings(doc).doc;
    }
    return null;
};

/**
 * Starts tracking a load-time migration, to count the page loads where it still writes to a
 * document, and whether the shared migration gives the same result.
 *
 * @param kind - What is migrated, used in the metric name.
 * @param observer - The document being migrated.
 * @param stored - The document as stored, when the observer also holds defaults the backend never
 * sees. Only its keys are read, before the migration runs, so it is not copied.
 * @returns Call once the migration has run.
 */
export const trackMigration = (kind: string, observer: Observer, stored?: Doc) => {
    const name = kind.replace(/[^\w.]/g, '_');
    const { metrics } = globalThis as { metrics?: { increment: (m: { metricsName: string }) => void } };
    const count = checked.get(name) ?? 0;
    if (!metrics || (reported.has(name) && count >= PARITY_MAX)) {
        return () => undefined;
    }
    checked.set(name, count + 1);
    const before = observer.json() as Doc;

    // the stored values are those in `before`, so only which keys are stored needs keeping
    const storedShape = object(stored) && count < PARITY_MAX ? shape(stored) : null;
    return () => {
        const after = observer.json();
        if (!reported.has(name) && wrote(before, after)) {
            reported.add(name);
            metrics.increment({ metricsName: `editor.migrate.${name}` });
        }

        if (count >= PARITY_MAX) {
            return;
        }
        let shared: Doc | null | undefined;
        let touched = false;
        try {
            const input = storedShape ? pick(before, storedShape) : before;
            const migrated = runShared(kind, input);

            // the version stamp alone is not a change
            touched = !!migrated && wrote({ ...input, schema_version: migrated.schema_version }, migrated);

            // the backend migrates the stored document, so defaults are layered on after, as the editor does
            shared = storedShape && migrated ? fill(migrated, before) : migrated;
        } catch {
            shared = undefined;
        }

        // parity is only worth sending for documents a migration still touches
        let outcome: string;
        if (shared === undefined) {
            outcome = `error.${name}`;
        } else if (!shared || (!wrote(before, after) && !touched)) {
            return;
        } else {
            const path = drift(before, after, shared);
            outcome = path
                ? `mismatch.${name}.${
                      path
                          .slice(0, PATH_DEPTH)
                          .join('.')
                          .replace(/[^\w.]/g, '_') || 'root'
                  }`
                : `match.${name}`;
        }
        if (!compared.has(outcome)) {
            compared.add(outcome);
            metrics.increment({ metricsName: `editor.migrate.parity.${outcome}` });
        }
    };
};
