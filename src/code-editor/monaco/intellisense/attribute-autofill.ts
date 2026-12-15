import type { Observer } from '@playcanvas/observer';
import type * as Monaco from 'monaco-editor';

import { backend } from '@/common/backend';
import { createLog } from '@/common/sentry';
import { WorkerClient } from '@/core/worker/worker-client';

const log = createLog('<PATH>');

export type Fix = Monaco.languages.TextEdit & {
    title?: string;
};

type ParseAttribute = {
    isAttribute: boolean;
    name: string;
    type: string;
    start: { line: number; column: number };
    end: { line: number; column: number };
};

const OWNER = 'attribute-autofill';

// a reload or close aborts the fetches in flight, which isn't a failure worth reporting. firefox
// aborts them before pagehide, so this has to be beforeunload, which the code editor never cancels
let unloading = false;
addEventListener('beforeunload', () => {
    unloading = true;
});

const fetchTypes = async (url: string): Promise<string> => {
    const typesURL = url.replace(/(\.min|\.dbg|\.prf)?\.js$/, '.d.ts');
    const res = await fetch(typesURL);
    return await res.text();
};

const NULL_EDIT_PROVIDER: Monaco.languages.CodeLensList = {
    lenses: [],
    dispose: () => {
        /* no-op */
    }
};

const buildFixAction = (
    model: Monaco.editor.ITextModel,
    marker: Monaco.editor.IMarkerData,
    fix: Fix
): Monaco.languages.CodeAction => {
    return {
        title: fix.title ?? 'Fix',
        diagnostics: [marker],
        kind: 'quickfix',
        isPreferred: true,
        edit: {
            edits: [
                {
                    resource: model.uri,
                    textEdit: fix,
                    versionId: model.getVersionId()
                } as Monaco.languages.IWorkspaceTextEdit
            ]
        }
    };
};

/**
 * JSDoc manipulation utilities
 */
const JSDocUtils = {
    ATTRIBUTE_TAGS: [
        '@attribute',
        '@range',
        '@precision',
        '@step',
        '@resource',
        '@curves',
        '@placeholder',
        '@size',
        '@enabledif',
        '@visibleif',
        '@color'
    ],

    /**
     * Get indentation from a line
     * @param line - The line to get the indentation from
     * @returns The indentation
     */
    getIndent(line: string): string {
        return line.match(/^(\s*)/)?.[0] || '';
    },

    /**
     * Create JSDoc block with specified tags
     * @param indent - The indentation to use
     * @param tags - The tags to add to the JSDoc block
     * @returns The JSDoc block
     */
    createJSDoc(indent: string, tags: string[]): string {
        const tagLines = tags.map((tag) => `${indent} * ${tag}`).join('\n');
        return `${indent}/**\n${tagLines}\n${indent} */\n`;
    },

    /**
     * Remove attribute tags from single-line JSDoc
     * @param content - The content to clean
     * @returns The cleaned content
     */
    cleanSingleLineJSDoc(content: string): string {
        let cleaned = content;
        JSDocUtils.ATTRIBUTE_TAGS.forEach((tag) => {
            cleaned = cleaned.replace(new RegExp(`\\s*\\*?\\s*${tag}\\s*`, 'g'), '');
        });
        return cleaned;
    },

    /**
     * Find lines containing attribute tags
     * @param lines - The lines to search
     * @param startLine - The start line number
     * @param endLine - The end line number
     * @returns The lines containing attribute tags
     */
    findAttributeLines(lines: string[], startLine: number, endLine: number): number[] {
        const linesToRemove = [];
        for (let i = startLine - 1; i < endLine; i++) {
            const line = lines[i];
            const hasAttributeTag = JSDocUtils.ATTRIBUTE_TAGS.some((tag) => line.includes(tag));
            if (hasAttributeTag) {
                linesToRemove.push(i + 1);
            }
        }
        return linesToRemove;
    },

    /**
     * Check if a specific tag exists in the JSDoc block
     * @param model - The text model
     * @param startLine - The start line of the JSDoc block
     * @param endLine - The end line of the JSDoc block
     * @param tag - The tag to check for (e.g., '@range', '@attribute')
     * @returns Whether the tag exists in the JSDoc block
     */
    hasTagInJSDoc(model: Monaco.editor.ITextModel, startLine: number, endLine: number, tag: string): boolean {
        const lines = model.getLinesContent();
        for (let i = startLine - 1; i < endLine; i++) {
            const line = lines[i];
            if (line.includes(tag)) {
                return true;
            }
        }
        return false;
    },

    /**
     * Apply multiple edits in reverse order to maintain line numbers
     * @param model - The text model to apply edits to
     * @param edits - The edits to apply
     */
    applyEditsReverse(model: Monaco.editor.ITextModel, edits: Monaco.editor.IIdentifiedSingleEditOperation[]): void {
        edits.reverse().forEach((edit) => model.applyEdits([edit]));
    }
};

/**
 * Fetches all ESM scripts
 *
 * @param cache - The file cache
 * @param filter - The paths to filter
 * @returns The scripts and deleted files
 */
const fetchModuleScripts = async (
    cache: Map<string, string>,
    filter: string[] = []
): Promise<[[string, string][], string[]]> => {
    const assets = (editor.call('assets:list') ?? []) as Observer[];

    // Get all the files that no longer exist. ie files in the cache, but not in esmScripts
    const deletedFiles = [];

    // loop over the file cache, remove any files that do no exist in the script assets
    const assetPaths: string[] = assets.map((asset) => editor.call('assets:virtualPath', asset)).filter(Boolean);
    for (const filePath in cache) {
        if (!assetPaths.includes(filePath)) {
            deletedFiles.push(filePath);
            cache.delete(filePath);
        }
    }

    const scripts = await Promise.all(
        assets.reduce(
            (acc: Promise<[string, string]>[], asset: Observer) => {
                // skip non-module assets
                if (!editor.call('assets:isModule', asset)) {
                    return acc;
                }

                // skip filtered paths
                const path: string = editor.call('assets:virtualPath', asset);
                if (!path || filter.includes(path)) {
                    return acc;
                }

                // skip cached files
                const hash: string = asset.get('file.hash');
                if (cache.get(path) === hash) {
                    return acc;
                }

                // Attempt to fetch the script
                try {
                    const url = editor.call('assets:realPath', asset);

                    const promise: Promise<[string, string] | null> = backend()
                        .transport.fetch(url)
                        .then((res) => res.text())
                        .then((content) => {
                            cache.set(path, hash);
                            return [path, content] as [string, string];
                        })
                        .catch((e) => {
                            if (unloading) {
                                return null;
                            }
                            // eslint-disable-next-line @typescript-eslint/no-unused-expressions -- tagged template call sets sentry fingerprint for grouping
                            log.error`failed to fetch esm script ${path}: ${e}`;
                            return null;
                        });
                    acc.push(promise);
                } catch (e) {
                    // eslint-disable-next-line @typescript-eslint/no-unused-expressions -- tagged template call sets sentry fingerprint for grouping
                    log.error`failed to fetch esm script ${path}: ${e}`;
                }
                return acc;
            },
            [] as Promise<[string, string]>[]
        )
    );

    return [scripts, deletedFiles];
};

/**
 * Generic function to modify JSDoc attributes
 * @param model - The text model
 * @param lineNumber - The line number of the member
 * @param attribute - The attribute object with JSDoc positioning
 * @param action - The action to perform
 */
const modifyJSDocAttribute = (
    model: Monaco.editor.ITextModel,
    lineNumber: number,
    attribute: ParseAttribute | null,
    action: 'add' | 'addSlider' | 'remove'
): void => {
    const lines = model.getLinesContent();

    // If start == end (same position), no JSDoc exists
    const hasJSDoc = !(attribute.start.line === attribute.end.line && attribute.start.column === attribute.end.column);

    // If JSDoc exists and spans only one line, it's single-line
    const isSingleLine = hasJSDoc && attribute.start.line === attribute.end.line - 1;

    if (hasJSDoc) {
        const jsDocStartLine = attribute.start.line;
        const jsDocEndLine = attribute.end.line;
        const startLineContent = lines[jsDocStartLine - 1];
        const indent = JSDocUtils.getIndent(startLineContent);

        if (action === 'remove') {
            JSDocActions.remove(model, lines, jsDocStartLine, jsDocEndLine, isSingleLine);
        } else {
            JSDocActions.add(model, jsDocStartLine, jsDocEndLine, startLineContent, indent, isSingleLine, action);
        }
    } else {
        // No JSDoc block - create new one
        const memberLine = lines[lineNumber - 1];
        const indent = JSDocUtils.getIndent(memberLine);
        const tags = action === 'addSlider' ? ['@attribute', '@range [0, 100]'] : ['@attribute'];
        const jsDoc = JSDocUtils.createJSDoc(indent, tags);

        model.applyEdits([
            {
                range: {
                    startLineNumber: lineNumber,
                    startColumn: 1,
                    endLineNumber: lineNumber,
                    endColumn: 1
                },
                text: jsDoc
            }
        ]);
    }
};

/**
 * Specific JSDoc actions
 */
const JSDocActions = {
    remove(
        model: Monaco.editor.ITextModel,
        lines: string[],
        startLine: number,
        endLine: number,
        isSingleLine: boolean
    ): void {
        if (isSingleLine) {
            const lineContent = lines[startLine - 1];
            const newContent = JSDocUtils.cleanSingleLineJSDoc(lineContent);

            if (newContent !== lineContent) {
                model.applyEdits([
                    {
                        range: {
                            startLineNumber: startLine,
                            startColumn: 1,
                            endLineNumber: startLine,
                            endColumn: lineContent.length + 1
                        },
                        text: newContent
                    }
                ]);
            }
        } else {
            const linesToRemove = JSDocUtils.findAttributeLines(lines, startLine, endLine);
            const edits: Monaco.editor.IIdentifiedSingleEditOperation[] = linesToRemove.map((lineNumber) => ({
                range: {
                    startLineNumber: lineNumber,
                    startColumn: 1,
                    endLineNumber: lineNumber + 1,
                    endColumn: 1
                },
                text: ''
            }));
            JSDocUtils.applyEditsReverse(model, edits);
        }
    },

    add(
        model: Monaco.editor.ITextModel,
        startLine: number,
        endLine: number,
        startLineContent: string,
        indent: string,
        isSingleLine: boolean,
        action: 'add' | 'addSlider'
    ): void {
        if (isSingleLine) {
            const tags = action === 'addSlider' ? ['@attribute', '@range [0, 100]'] : ['@attribute'];
            const newJsDoc = JSDocUtils.createJSDoc(indent, tags).slice(0, -1); // Remove trailing newline

            model.applyEdits([
                {
                    range: {
                        startLineNumber: startLine,
                        startColumn: 1,
                        endLineNumber: startLine,
                        endColumn: startLineContent.length + 1
                    },
                    text: newJsDoc
                }
            ]);
        } else {
            const insertLine = startLine + 1;
            let tagsToAdd;

            if (action === 'addSlider') {
                // Check if @range already exists using the utility function
                const hasRangeTag = JSDocUtils.hasTagInJSDoc(model, startLine, endLine, '@range');
                tagsToAdd = hasRangeTag
                    ? `${indent} * @attribute\n`
                    : `${indent} * @attribute\n${indent} * @range [0, 100]\n`;
            } else {
                tagsToAdd = `${indent} * @attribute\n`;
            }

            model.applyEdits([
                {
                    range: {
                        startLineNumber: insertLine,
                        startColumn: 1,
                        endLineNumber: insertLine,
                        endColumn: 1
                    },
                    text: tagsToAdd
                }
            ]);
        }
    }
};

/**
 * Add @attribute tag to a member using JSDoc position information
 * @param model - The text model
 * @param lineNumber - The line number of the member
 * @param attribute - The attribute object with JSDoc positioning
 */
const addAttributeToMember = (
    model: Monaco.editor.ITextModel,
    lineNumber: number,
    attribute: ParseAttribute | null = null
): void => {
    modifyJSDocAttribute(model, lineNumber, attribute, 'add');
};

/**
 * Add `@attribute` and `@range` tags to a member for slider functionality
 * @param model - The text model
 * @param lineNumber - The line number of the member
 * @param attribute - The attribute object with JSDoc positioning
 */
const addSliderAttributeToMember = (
    model: Monaco.editor.ITextModel,
    lineNumber: number,
    attribute: ParseAttribute | null = null
) => {
    modifyJSDocAttribute(model, lineNumber, attribute, 'addSlider');
};

/**
 * Remove `@attribute` tag from a member using JSDoc position information
 * @param model - The text model
 * @param lineNumber - The line number of the member
 * @param attribute - The attribute object with JSDoc positioning
 */
const removeAttributeFromMember = (
    model: Monaco.editor.ITextModel,
    lineNumber: number,
    attribute: ParseAttribute | null = null
) => {
    modifyJSDocAttribute(model, lineNumber, attribute, 'remove');
};

editor.once('load', () => {
    // start worker client
    const workerClient = new WorkerClient(`${config.url.frontend}js/esm-script.worker.js`);
    workerClient.once('init', async () => {
        // get Playcanvas Types
        const types = await fetchTypes(config.url.engine).catch((e) => {
            if (!unloading) {
                throw e;
            }
            return null;
        });
        if (types === null) {
            return;
        }

        // file cache
        const fileCache = new Map();

        // model dirty flags
        const modelDirtyFlags = new Map();
        // model timeout storage
        const modelTimeouts = new Map();

        // attribute sequence number
        let asn = 0;

        // busy flag
        let busy = false;

        // attributes handler
        workerClient.on('attributes:get', (currAsn, uri, attributes, errors) => {
            // discard old requests
            if (asn !== currAsn) {
                return;
            }

            // get model from uri
            const url = monaco.Uri.parse(uri);
            const model = monaco.editor.getModel(url);
            if (!model) {
                return;
            }

            // Store attributes for code lens provider
            modelAttributes.set(model, attributes);
            parsedVersions.set(model, requestedVersions.get(model));

            // Set busy to false so code lens provider can work
            busy = false;

            // Handle errors only (no markers for attributes since we use code lenses)
            if (errors && errors.length > 0) {
                // Store errors with fixes for code actions
                const errorsWithFixes = errors.filter((error) => error.fix);
                if (errorsWithFixes.length > 0) {
                    modelMarkersWithFixes.set(model, errorsWithFixes);
                }

                monaco.editor.setModelMarkers(model, OWNER, errors);
            } else {
                // Clear any existing markers
                monaco.editor.setModelMarkers(model, OWNER, []);
                modelMarkersWithFixes.delete(model);
            }

            // Set up model disposal listeners only once
            if (!modelDirtyFlags.has(model)) {
                model.onWillDispose(() => {
                    modelAttributes.delete(model);
                    modelMarkersWithFixes.delete(model);
                    modelDirtyFlags.delete(model);
                    clearTimeout(modelTimeouts.get(model));
                    modelTimeouts.delete(model);
                    lastKnownLenses.delete(model);
                });
            }

            // Fire code lens change event to refresh code lenses
            codeLensChangeEmitter.fire(null);
        });

        /**
         * Send a request to fetch attributes for a given model
         *
         * @param model - The model
         */
        const fetchAttributes = async (model: Monaco.editor.IModel) => {
            if (model.isDisposed()) {
                return;
            }

            // get model content
            const uri = model.uri.toString();
            const value = model.getValue();

            // fetch scripts
            const asset = editor.call('view:asset', model.id);
            if (!asset) {
                return;
            }
            const path = editor.call('assets:virtualPath', asset);
            if (!path) {
                return;
            }
            const [scripts, deletedFiles] = await fetchModuleScripts(fileCache, [path]);

            // closing the tab or deleting the asset disposes the model during the fetch
            if (model.isDisposed()) {
                return;
            }
            scripts.push([path, value]);
            scripts.push(['/playcanvas.d.ts', types]);

            // submit request
            requestedVersions.set(model, model.getVersionId());
            workerClient.send('attributes:get', ++asn, uri, path, scripts, deletedFiles);
            busy = true;
        };

        // Store parsed attributes for code lens
        const modelAttributes = new Map();

        // model versions the attributes were requested and parsed for; lens line numbers only hold for
        // the parsed version, so a lens clicked after further edits must not apply
        const requestedVersions = new WeakMap<Monaco.editor.IModel, number>();
        const parsedVersions = new WeakMap<Monaco.editor.IModel, number>();

        // Store markers with fixes for code actions
        const modelMarkersWithFixes = new Map();

        // Cache last-known lenses per model to avoid flicker when busy
        const lastKnownLenses = new Map();

        // Helper to convert an active lens into an inactive (no-op) lens
        const toInactiveLens = (lens) => ({
            ...lens,
            command: lens.command ? { id: 'attribute-autofill:inactive', title: lens.command.title } : undefined
        });

        // Create an event emitter for code lens changes
        const codeLensChangeEmitter = new monaco.Emitter();

        // register code lens provider
        monaco.languages.registerCodeLensProvider('javascript', {
            // @ts-expect-error - Monaco types are overly strict about IEvent<CodeLensProvider>
            onDidChange: codeLensChangeEmitter.event,
            provideCodeLenses: (model: Monaco.editor.ITextModel, _token: Monaco.CancellationToken) => {
                // While busy analyzing, keep previous lenses visible (as inactive) to avoid flicker
                if (busy) {
                    const cached = lastKnownLenses.get(model);
                    if (cached?.inactive) {
                        return cached.inactive;
                    }
                    if (cached?.active) {
                        return cached.active;
                    }
                    return NULL_EDIT_PROVIDER;
                }

                const attributes = modelAttributes.get(model);

                // If we have no attributes yet, keep showing last-known lenses (active)
                if (!attributes) {
                    const cached = lastKnownLenses.get(model);
                    if (cached?.active) {
                        return cached.active;
                    }
                    return NULL_EDIT_PROVIDER;
                }

                const lenses = [];

                // Process all parsed attributes
                for (const className in attributes) {
                    const classAttributes = attributes[className];

                    for (const attribute of classAttributes) {
                        // Assume we have the correct attribute data from the worker
                        const memberName = attribute.name || `member_line_${attribute.start.line}`;

                        // Skip private members if the attribute has a name property
                        if (memberName.startsWith('#') || memberName.startsWith('_')) {
                            continue;
                        }

                        // Use the worker-provided positioning for code lens placement
                        const lensLine = attribute.start.line;

                        const lens = {
                            range: {
                                startLineNumber: lensLine,
                                startColumn: 1,
                                endLineNumber: lensLine,
                                endColumn: 1
                            },
                            id: `attribute-${attribute.start.line}`,
                            command: {
                                id: attribute.isAttribute ? 'removeAttribute' : 'makeAttribute',
                                title: attribute.isAttribute ? 'Remove Attribute' : 'Make Attribute',
                                arguments: [model.uri, attribute.start.line, attribute, parsedVersions.get(model)]
                            }
                        };

                        lenses.push(lens);

                        // Add "Make Slider Attribute" lens for number types (only if not already an attribute)
                        if (!attribute.isAttribute && attribute.type === 'number') {
                            const sliderLens = {
                                range: {
                                    startLineNumber: lensLine,
                                    startColumn: 1,
                                    endLineNumber: lensLine,
                                    endColumn: 1
                                },
                                id: `slider-attribute-${attribute.start.line}`,
                                command: {
                                    id: 'makeSliderAttribute',
                                    title: 'Make Slider Attribute',
                                    arguments: [model.uri, attribute.start.line, attribute, parsedVersions.get(model)]
                                }
                            };
                            lenses.push(sliderLens);
                        }
                    }
                }

                const active = {
                    lenses,
                    dispose: () => {
                        /* no-op */
                    }
                };
                const inactive = {
                    lenses: lenses.map(toInactiveLens),
                    dispose: () => {
                        /* no-op */
                    }
                };
                lastKnownLenses.set(model, { active, inactive });

                // edits since the parse shift the lines, so show the lenses inactive until it catches up
                return model.getVersionId() === parsedVersions.get(model) ? active : inactive;
            }
        });

        // Register a no-op command for inactive lenses shown while updating
        monaco.editor.registerCommand('attribute-autofill:inactive', () => {
            /* no-op */
        });

        // Register commands for the code lens actions
        monaco.editor.registerCommand('makeAttribute', async (accessor, uri, lineNumber, attribute, versionId) => {
            const model = monaco.editor.getModel(uri);
            if (model && model.getVersionId() === versionId) {
                addAttributeToMember(model, lineNumber, attribute);

                // Force immediate re-fetch of attributes to update code lens positions
                modelDirtyFlags.set(model, true);
                clearTimeout(modelTimeouts.get(model));
                await fetchAttributes(model);
                modelDirtyFlags.set(model, false);

                // Fire the code lens change event to trigger refresh
                codeLensChangeEmitter.fire(null);
            }
        });

        monaco.editor.registerCommand('removeAttribute', async (accessor, uri, lineNumber, attribute, versionId) => {
            const model = monaco.editor.getModel(uri);
            if (model && model.getVersionId() === versionId) {
                removeAttributeFromMember(model, lineNumber, attribute);

                // Force immediate re-fetch of attributes to update code lens positions
                clearTimeout(modelTimeouts.get(model));
                modelDirtyFlags.set(model, true);
                await fetchAttributes(model);
                modelDirtyFlags.set(model, false);
            }
        });

        monaco.editor.registerCommand(
            'makeSliderAttribute',
            async (accessor, uri, lineNumber, attribute, versionId) => {
                const model = monaco.editor.getModel(uri);
                if (model && model.getVersionId() === versionId) {
                    addSliderAttributeToMember(model, lineNumber, attribute);

                    // Force immediate re-fetch of attributes to update code lens positions;
                    modelDirtyFlags.set(model, true);
                    clearTimeout(modelTimeouts.get(model));
                    await fetchAttributes(model);
                    modelDirtyFlags.set(model, false);
                }
            }
        );

        /**
         * Register a code action provider for error fixes
         */
        monaco.languages.registerCodeActionProvider('javascript', {
            provideCodeActions: (model: Monaco.editor.ITextModel) => {
                const actions = [];

                if (!busy) {
                    // Get all markers for this model, not just context markers
                    const allMarkers = monaco.editor.getModelMarkers({ owner: OWNER });
                    const modelMarkers = allMarkers.filter(
                        (marker) => marker.resource.toString() === model.uri.toString()
                    );

                    modelMarkers.forEach((marker: Monaco.editor.IMarker) => {
                        // Process any provided fixes for the marker (both errors and warnings)
                        const markersWithFixes = modelMarkersWithFixes.get(model);
                        if (markersWithFixes) {
                            // Match by position instead of message for more reliable matching
                            const error = markersWithFixes.find(
                                (error) =>
                                    error.startLineNumber === marker.startLineNumber &&
                                    error.startColumn === marker.startColumn &&
                                    error.endLineNumber === marker.endLineNumber &&
                                    error.endColumn === marker.endColumn
                            );

                            if (error?.fix) {
                                actions.push(buildFixAction(model, marker, error.fix));
                            }
                        }
                    });
                }

                return {
                    actions,
                    dispose: async () => {
                        // No cleanup needed - this provider doesn't hold persistent resources
                    }
                };
            }
        });

        /**
         * Initialize the request for a given model
         *
         * @param assetId - The asset id
         */
        const init = async (assetId: string) => {
            if (!assetId) {
                return;
            }
            const model: Monaco.editor.ITextModel = editor.call('views:get', assetId);
            if (!model) {
                // FIXME: View is not defined sometimes
                console.warn('No view found with id:', assetId);
                return;
            }

            // check if module
            const asset = editor.call('assets:get', assetId);
            if (!asset) {
                return;
            }
            const name = asset.get('name') ?? '';
            if (!/\.mjs$/.test(name)) {
                return;
            }

            // make initial request
            await fetchAttributes(model);

            // listen for changes
            if (!modelDirtyFlags.has(model)) {
                modelDirtyFlags.set(model, false);
                model.onDidChangeContent(() => {
                    modelDirtyFlags.set(model, true);

                    // Debounce the refetch to avoid too many requests
                    clearTimeout(modelTimeouts.get(model));
                    modelTimeouts.set(
                        model,
                        setTimeout(async () => {
                            if (modelDirtyFlags.get(model)) {
                                await fetchAttributes(model);
                                modelDirtyFlags.set(model, false);
                            }
                        }, 1000)
                    );
                });

                // Listen for model disposal to clean up the dirty flag
                model.onWillDispose(() => {
                    clearTimeout(modelTimeouts.get(model));
                    modelTimeouts.delete(model);
                    modelDirtyFlags.delete(model);
                });
            }
        };

        init(editor.call('documents:getFocused'));
        editor.on('documents:focus', (assetId) => init(assetId));
    });

    workerClient.once('ready', () => workerClient.send('init', config.url.frontend));
    workerClient.start();

    window.addEventListener('beforeunload', () => {
        workerClient.stop();
    });
});
