/**
 * File bytes, keyed by `/`-separated path.
 */
export type Files = Record<string, Uint8Array>;

/**
 * An asset's file block, or one of its variants.
 */
export type AssetFile = {
    filename: string;
    size?: number;
    hash?: string;
    url?: string;
    variants?: Record<string, AssetFile>;
    [key: string]: unknown;
};

/**
 * The asset data fields the export reads.
 */
export type AssetData = {
    assets?: (number | string)[];
    jsonAsset?: number | string;
    textureAssets?: (number | string)[];
    info?: { maps?: unknown[] };
    moduleName?: string;
    glueScriptId?: number | string;
    fallbackScriptId?: number | string;
    loadingType?: number;
    [key: string]: unknown;
};

/**
 * The offline asset document, plus its `id`.
 */
export type AssetDoc = {
    id: number;
    item_id: string;
    name: string;
    type: string;
    revision: number;
    file: AssetFile | null;
    data: AssetData | null;
    preload: boolean;
    source: boolean;
    exclude?: boolean;
    task?: string | null;
    path: number[];
    tags: string[];
    i18n: Record<string, unknown>;
    [key: string]: unknown;
};

/**
 * What the export reads: the project's docs and every byte it writes, so it needs no network.
 */
export type ExportInput = {
    project: { id: number; name: string; settings: Record<string, unknown> };

    /**
     * The scenes to export, primary first.
     */
    scenes: { id: number; name: string; data: Record<string, unknown> }[];

    /**
     * Every asset document, folders included, keyed by id.
     */
    assets: Record<string, AssetDoc>;

    /**
     * The file bytes of the `exportable` assets and the loading screen script, keyed
     * `files/assets/<id>/<revision>/<filename>`.
     */
    files: Files;

    /**
     * The export static files, keyed by `STATIC_FILES` path.
     */
    statics: Files;

    /**
     * The project thumbnails, keyed `<size>.jpg`, or null without a project image.
     */
    thumbs: Files | null;
    options: { name: string; engineVersion: string; optimizeSceneFormat: boolean };
};

/**
 * An export failure whose message is shown to the user, as hosted's.
 */
export class ExportError extends Error {}

/**
 * Whether the export keeps an asset, as hosted's `loadAssets`: neither a source nor excluded.
 *
 * @param a - The asset document.
 * @returns True to export it.
 */
export const exportable = (a: Pick<AssetDoc, 'source' | 'exclude'>) => a.source === false && !a.exclude;
