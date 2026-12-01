import type { EventHandle, Observer, ObserverList } from '@playcanvas/observer';
import { Container, Button, Menu, BindingObserversToElement, Label } from '@playcanvas/pcui';

import { bytesToHuman, convertDatetime, escapeHtml, isHttpUrl } from '@/common/utils';
import { LOAD_SCRIPT_AS_ASSET, LOAD_SCRIPT_BEFORE_ENGINE, LOAD_SCRIPT_AFTER_ENGINE } from '@/core/constants';
import { collectFolderTargets, FOLDER_FLAGS } from '@/editor/assets/folder-flags';
import type { FolderFlag } from '@/editor/assets/folder-flags';

import { AnimationAssetInspector } from './assets/animation';
import { AnimationAssetInspectorPreview } from './assets/animation-preview';
import { AnimStateGraphAssetInspector } from './assets/animstategraph';
import type { AssetInspectorPreviewBase } from './assets/asset-preview-base';
import { AudioAssetInspector } from './assets/audio';
import { BundleAssetInspector } from './assets/bundle';
import { ContainerAssetInspector } from './assets/container';
import { CssAssetInspector } from './assets/css';
import { CubemapAssetInspector } from './assets/cubemap';
import { CubemapAssetInspectorPreview } from './assets/cubemap-preview';
import { FontAssetInspector } from './assets/font';
import { FontAssetInspectorPreview } from './assets/font-preview';
import { FontSourceAssetInspector } from './assets/font-source';
import { GSplatAssetInspector } from './assets/gsplat';
import { HtmlAssetInspector } from './assets/html';
import { JsonAssetInspector } from './assets/json';
import { MaterialAssetInspector } from './assets/material';
import { MaterialAssetInspectorPreview } from './assets/material-preview';
import { ModelAssetInspector } from './assets/model';
import { ModelAssetInspectorPreview } from './assets/model-preview';
import { RenderAssetInspector } from './assets/render';
import { RenderAssetInspectorPreview } from './assets/render-preview';
import { SceneSourceAssetInspector } from './assets/scene-source';
import { ScriptAssetInspector } from './assets/script';
import { ShaderAssetInspector } from './assets/shader';
import { SpriteAssetInspector } from './assets/sprite';
import { SpriteAssetInspectorPreview } from './assets/sprite-preview';
import { TemplateAssetInspectorPreview } from './assets/template-preview';
import { TextAssetInspector } from './assets/text';
import { TextureAssetInspector } from './assets/texture';
import { TextureAssetInspectorPreview } from './assets/texture-preview';
import { TextureSourceAssetInspector } from './assets/texture-source';
import { WasmAssetInspector } from './assets/wasm';
import type { Attribute } from './attribute.type.d';
import { AttributesInspector } from './attributes-inspector';

const assetInspectors = new Map<string, new (...args: any[]) => any>();
assetInspectors.set('animation', AnimationAssetInspector);
assetInspectors.set('animstategraph', AnimStateGraphAssetInspector);
assetInspectors.set('audio', AudioAssetInspector);
assetInspectors.set('bundle', BundleAssetInspector);
assetInspectors.set('container', ContainerAssetInspector);
assetInspectors.set('css', CssAssetInspector);
assetInspectors.set('cubemap', CubemapAssetInspector);
assetInspectors.set('font', FontAssetInspector);
assetInspectors.set('gsplat', GSplatAssetInspector);
assetInspectors.set('html', HtmlAssetInspector);
assetInspectors.set('json', JsonAssetInspector);
assetInspectors.set('material', MaterialAssetInspector);
assetInspectors.set('model', ModelAssetInspector);
assetInspectors.set('render', RenderAssetInspector);
assetInspectors.set('script', ScriptAssetInspector);
assetInspectors.set('shader', ShaderAssetInspector);
assetInspectors.set('sprite', SpriteAssetInspector);
assetInspectors.set('text', TextAssetInspector);
assetInspectors.set('texture', TextureAssetInspector);
assetInspectors.set('textureatlas', TextureAssetInspector);
assetInspectors.set('wasm', WasmAssetInspector);

const sourceAssetInspectors = new Map<string, new (...args: any[]) => any>();
sourceAssetInspectors.set('font', FontSourceAssetInspector);
sourceAssetInspectors.set('scene', SceneSourceAssetInspector);
sourceAssetInspectors.set('texture', TextureSourceAssetInspector);

const assetInspectorPreviews = new Map<string, new (...args: any[]) => any>();
assetInspectorPreviews.set('animation', AnimationAssetInspectorPreview);
assetInspectorPreviews.set('cubemap', CubemapAssetInspectorPreview);
assetInspectorPreviews.set('font', FontAssetInspectorPreview);
assetInspectorPreviews.set('material', MaterialAssetInspectorPreview);
assetInspectorPreviews.set('model', ModelAssetInspectorPreview);
assetInspectorPreviews.set('render', RenderAssetInspectorPreview);
assetInspectorPreviews.set('sprite', SpriteAssetInspectorPreview);
assetInspectorPreviews.set('texture', TextureAssetInspectorPreview);
assetInspectorPreviews.set('template', TemplateAssetInspectorPreview);
assetInspectorPreviews.set('textureatlas', TextureAssetInspectorPreview);

const CLASS_ROOT = 'asset-inspector';

const ATTRIBUTES: Attribute[] = [
    {
        label: 'ID',
        alias: 'id',
        path: 'id',
        reference: 'asset:id',
        type: 'label',
        args: {
            allowTextSelection: true
        }
    },
    {
        label: 'Assets',
        path: 'assets',
        type: 'label'
    },
    {
        label: 'Name',
        path: 'name',
        reference: 'asset:name',
        type: 'string'
    },
    {
        label: 'Filename',
        path: 'filename',
        type: 'label'
    },
    {
        label: 'Tags',
        alias: 'tags',
        path: 'tags',
        reference: 'asset:tags',
        type: 'tags',
        args: {
            type: 'string',
            placeholder: 'Add Tags'
        }
    },
    {
        label: 'Runtime',
        alias: 'source',
        type: 'label',
        reference: 'asset:runtime'
    },
    {
        label: 'Type',
        alias: 'type',
        reference: 'asset:type',
        type: 'label',
        args: {
            renderChanges: false
        }
    },
    {
        label: 'Exclude',
        path: 'exclude',
        reference: 'asset:exclude',
        type: 'boolean'
    },
    {
        label: 'Preload',
        path: 'preload',
        alias: 'preload',
        reference: 'asset:preload',
        type: 'boolean'
    },
    // a folder's flags are never read at runtime, so a folder shows these instead: they read and
    // write the flag on everything inside it, subfolders included
    {
        label: 'Exclude',
        alias: 'folderExclude',
        reference: 'asset:folder:exclude',
        type: 'boolean'
    },
    {
        label: 'Preload',
        alias: 'folderPreload',
        reference: 'asset:folder:preload',
        type: 'boolean'
    },
    {
        label: 'Loading Order',
        alias: 'loadingOrder',
        type: 'button',
        reference: 'asset:script:order',
        args: {
            text: 'MANAGE'
        }
    },
    {
        label: 'Loading Type',
        path: 'data.loadingType',
        type: 'select',
        reference: 'asset:script:loadingType',
        args: {
            type: 'number',
            options: [
                { v: LOAD_SCRIPT_AS_ASSET, t: 'Asset' },
                { v: LOAD_SCRIPT_BEFORE_ENGINE, t: 'Before Engine' },
                { v: LOAD_SCRIPT_AFTER_ENGINE, t: 'After Engine' }
            ]
        }
    },
    {
        label: 'Size',
        alias: 'size',
        reference: 'asset:size',
        type: 'label',
        args: {
            renderChanges: false
        }
    },
    {
        label: 'Source',
        alias: 'source_asset_id',
        type: 'label',
        reference: 'asset:source',
        args: {
            renderChanges: false
        }
    },
    {
        label: 'Created',
        type: 'label',
        path: 'createdAt',
        alias: 'created',
        reference: 'asset:created',
        args: {
            renderChanges: false
        }
    },
    {
        label: 'License',
        alias: 'license',
        reference: 'asset:license',
        type: 'label',
        args: {
            allowTextSelection: true
        }
    },
    {
        label: 'Author',
        alias: 'author',
        reference: 'asset:author',
        type: 'label',
        args: {
            allowTextSelection: true
        }
    }
];

// Hide fields based on current asset type
const HIDDEN_FIELDS = {
    tags: ['folder.source', 'scene.source', 'texture.source', 'font.source', 'legacyScripts'],
    source_asset_id: ['folder.source', 'scene.source', 'texture.source', 'font.source', 'legacyScripts'],
    exclude: ['folder.source', 'scene.source', 'texture.source', 'font.source', 'legacyScripts'],
    preload: ['folder.source', 'scene.source', 'texture.source', 'font.source', 'legacyScripts'],
    assets: ['single', 'legacyScripts'],
    id: ['multi', 'legacyScripts'],
    size: ['folder.source', 'legacyScripts'],
    source: ['legacyScripts'],
    name: ['multi', 'legacyScripts'],
    filename: ['notLegacyScripts'],
    // license and author fields are available for source scene assets only for now
    license: ['container', 'render', 'folder', 'folder.source', 'legacyScripts'],
    author: ['container', 'render', 'folder', 'folder.source', 'legacyScripts']
};

const isModelAsset = (asset) => {
    const filename = asset.get('file.filename');
    return (filename && String(filename).match(/\.glb$/) !== null) || asset.get('type') === 'gsplat';
};

const isTextureAsset = (asset) => {
    const type = asset.get('type');
    return type && ['texture', 'textureatlas'].indexOf(type) !== -1;
};

// handle opening a list of assets
editor.method('assets:open', (assets) => {
    const hostname = window.location.hostname;
    const encodeUrl = (url) => {
        return encodeURIComponent(`https://${hostname}${url}`);
    };

    const modelUrls = [];
    const textureUrls = [];

    assets.forEach((asset) => {
        if (isModelAsset(asset)) {
            modelUrls.push(`load=${encodeUrl(asset.get('file.url'))}`);
        } else if (isTextureAsset(asset)) {
            const isRGBM = !!asset.get('data.rgbm');

            textureUrls.push(`load=${encodeUrl(asset.get('file.url'))}`);
            if (isRGBM) {
                textureUrls.push('type=rgbm');
            }

            const basisUrl = asset.get('file.variants.basis.url');
            if (basisUrl) {
                textureUrls.push(`load=${encodeUrl(basisUrl)}`);
                if (isRGBM) {
                    textureUrls.push('type=rgbm');
                }
            }
        }
    });

    if (modelUrls.length) {
        window.open(`/model-viewer?${modelUrls.join('&')}`);
    }

    if (textureUrls.length) {
        window.open(`/texture-tool?${textureUrls.join('&')}`);
    }
});

class AssetInspector extends Container {
    args: Record<string, unknown>;

    private _projectSettings: Observer;

    private _editableTypes: Record<string, boolean>;

    private _assetTypes: string[];

    private _licenseTypes: any[] | null = null;

    private _attributesInspector: AttributesInspector;

    private _containerButtons: Container;

    private _btnDownloadAsset: Button;

    private _btnOpenInViewer: Button;

    private _btnEditAsset: Button;

    private _btnEditDropdown: Button;

    private _menuEditAsset: Menu;

    private _btnEditSprite: Button;

    private _typedAssetInspectors: Record<string, any> = {};

    private _typedAssetPreviews: Record<string, AssetInspectorPreviewBase & { updatePreview?(): void }> = {};

    private _assetsList: ObserverList;

    private _assets: Observer[] | null = null;

    private _assetEvents: EventHandle[] = [];

    private _renameError: Label | null = null;

    // events on the assets inside the selected folders, rebound whenever their contents are re-read
    private _folderContentEvents: EventHandle[] = [];

    private _folderFlagsTimeout: ReturnType<typeof setTimeout> | null = null;

    // set while the folder flag fields are written from the assets, so that is not taken as a click
    private _refreshingFolderFlags = false;

    constructor(args: Record<string, unknown> = {}) {
        args.flex = true;

        super(args);

        this.args = args;

        this.class.add(CLASS_ROOT);

        this._projectSettings = args.projectSettings as Observer;
        this._editableTypes = args.editableTypes as Record<string, boolean>;

        this._assetTypes = editor.call('schema:assets:list').map((type) => type.toLowerCase());
        this._attributesInspector = new AttributesInspector({
            history: args.history,
            attributes: ATTRIBUTES
        });
        this.append(this._attributesInspector);

        this._containerButtons = new Container({
            flex: true,
            flexDirection: 'row'
        });
        this.append(this._containerButtons);

        // add download button
        this._btnDownloadAsset = new Button({
            text: 'DOWNLOAD',
            icon: 'E228',
            ignoreParent: true
        });
        this._btnDownloadAsset.style.flex = '1';

        this._containerButtons.append(this._btnDownloadAsset);

        this._btnDownloadAsset.on('click', this._onClickDownloadAsset.bind(this));

        // open in viewer button
        this._btnOpenInViewer = new Button({
            text: 'OPEN IN VIEWER',
            icon: 'E117',
            ignoreParent: true
        });
        this._btnOpenInViewer.style.flex = '1';

        this._containerButtons.append(this._btnOpenInViewer);

        this._btnOpenInViewer.on('click', this._onClickOpenInViewer.bind(this));

        // add edit button
        this._btnEditAsset = new Button({
            text: editor.call('permissions:write') ? 'EDIT' : 'VIEW',
            icon: 'E130',
            ignoreParent: true
        });
        this._btnEditAsset.style.flex = '1';
        const evtBtnEditPermissions = editor.on('permissions:writeState', (state) => {
            this._btnEditAsset.text = state ? 'EDIT' : 'VIEW';
        });
        this._btnEditAsset.once('destroy', () => {
            evtBtnEditPermissions.unbind();
        });
        this._btnEditAsset.on('click', this._onClickEditAsset.bind(this));
        this._containerButtons.append(this._btnEditAsset);

        // dropdown arrow to pick a specific editor
        this._btnEditDropdown = new Button({
            class: 'pc-icon',
            icon: 'E235',
            ignoreParent: true
        });
        this._btnEditDropdown.style.flexShrink = '0';
        this._btnEditDropdown.style.marginLeft = '-4px';
        this._containerButtons.append(this._btnEditDropdown);

        const writeLabel = editor.call('permissions:write') ? 'Edit' : 'View';
        this._menuEditAsset = new Menu({
            items: [
                {
                    text: `${writeLabel} in Web`,
                    icon: 'E130',
                    onSelect: () => editor.call('assets:edit', this._assets[0], 'web')
                },
                {
                    text: `${writeLabel} in VS Code`,
                    icon: 'E130',
                    onSelect: () => editor.call('assets:edit', this._assets[0], 'vscode')
                },
                {
                    text: `${writeLabel} in Cursor`,
                    icon: 'E130',
                    onSelect: () => editor.call('assets:edit', this._assets[0], 'cursor')
                },
                {
                    text: `${writeLabel} in Antigravity IDE`,
                    icon: 'E130',
                    onSelect: () => editor.call('assets:edit', this._assets[0], 'antigravity-ide')
                }
            ]
        });
        editor.call('layout.root').append(this._menuEditAsset);

        this._btnEditDropdown.on('click', () => {
            const rect = this._btnEditDropdown.dom.getBoundingClientRect();
            this._menuEditAsset.hidden = false;
            this._menuEditAsset.position(rect.right, rect.bottom);
        });

        // add edit button
        this._btnEditSprite = new Button({
            text: 'SPRITE EDITOR',
            icon: 'E413'
        });
        this._btnEditSprite.style.flex = '1';
        this._btnEditSprite.on('click', this._onClickEditSprite.bind(this));
        this._containerButtons.append(this._btnEditSprite);

        this._attributesInspector.getField('loadingOrder').on('click', this._onClickLoadingOrder.bind(this));

        // a click on a folder's flag writes it to everything inside. a mixed field ticks on click
        FOLDER_FLAGS.forEach((flag) => {
            this._folderFlagField(flag).on('change', (value: boolean | null) => {
                if (this._refreshingFolderFlags || !this._assets || value === null) {
                    return;
                }
                editor.call('assets:folder:setFlag', this._assets, flag, value);
                // put the field back in step even when nothing was written, e.g. without write access
                this._refreshFolderFlags();
            });
        });

        // one way binding from observers to element for name field
        // because the other way is handled by calling assets:rename
        const nameField = this._attributesInspector.getField('name');
        nameField.binding = new BindingObserversToElement({
            history: args.history
        });
        this._renameError = new Label({
            class: 'asset-rename-error',
            hidden: true
        });
        nameField.parent.class.add('asset-rename-error-group');
        nameField.parent.append(this._renameError);

        this._assetTypes.forEach((assetType) => {
            // check if class exists
            const cls = assetInspectors.get(assetType);
            if (cls) {
                const inspector = new cls({
                    hidden: true,
                    assets: args.assets,
                    entities: args.entities,
                    projectSettings: args.projectSettings,
                    history: args.history,
                    inspectorPanel: args.inspectorPanel,
                    inspectorPanelSecondary: args.inspectorPanelSecondary
                });

                this._typedAssetInspectors[assetType] = inspector;

                this.append(inspector);
            }
            const clsSource = sourceAssetInspectors.get(assetType);
            if (clsSource) {
                const inspector = new clsSource({
                    hidden: true,
                    assets: args.assets,
                    projectSettings: args.projectSettings,
                    history: args.history
                });

                this._typedAssetInspectors[`${assetType}-source`] = inspector;

                this.append(inspector);
            }
            const clsPreview = assetInspectorPreviews.get(assetType);
            if (clsPreview) {
                const inspector = new clsPreview({
                    hidden: true,
                    assets: args.assets,
                    projectSettings: args.projectSettings,
                    history: args.history
                });

                this._typedAssetPreviews[assetType] = inspector;

                this.prepend(inspector);
            }
        });

        this._assetsList = args.assets as ObserverList;
    }

    _onClickDownloadAsset(evt: MouseEvent) {
        editor.call('assets:download', this._assets[0]);
    }

    _onClickOpenInViewer(evt: MouseEvent) {
        editor.call('assets:open', this._assets);
    }

    _onClickEditAsset(evt: MouseEvent) {
        editor.call('assets:edit', this._assets[0]);
    }

    _onClickEditSprite(evt: MouseEvent) {
        editor.call('picker:sprites', this._assets[0]);
    }

    _onClickSourceAsset(evt: MouseEvent) {
        const sourceId = this._assets[0].get('source_asset_id');
        if (!sourceId) {
            return;
        }

        const asset = editor.call('assets:get', sourceId);

        if (!asset) {
            return;
        }

        editor.call('selector:set', 'asset', [asset]);
    }

    _onClickLoadingOrder() {
        editor.call('selector:set', 'editorSettings', [editor.call('settings:projectUser')]);
        setTimeout(() => {
            editor.call('editorSettings:panel:foldAll');
            editor.call('editorSettings:panel:unfold', 'scripts-order');
        }, 0);
    }

    _updateFileSize(path?: string) {
        if (!this._assets) {
            return;
        }

        const totalSize = this._assets
            .map((asset) => {
                return asset.has('file.size') ? asset.get('file.size') : 0;
            })
            .reduce((total, curr) => {
                return total + curr;
            });

        this._attributesInspector.getField('size').values = this._assets.map((asset) => {
            return bytesToHuman(totalSize);
        });
    }

    _updateDates(path?: string) {
        if (!this._assets) {
            return;
        }

        this._attributesInspector.getField('createdAt').values = this._assets.map((asset) => {
            return asset.get('createdAt') && convertDatetime(asset.get('createdAt'));
        });
    }

    _buildLicenseHtml(licenseId: string) {
        const licenseData = this._licenseTypes.find((el) => el.id === licenseId);
        if (!licenseData) {
            return '<Error>';
        }
        return this._buildLinkHtml(licenseData.name, licenseData.url);
    }

    _buildAuthorHtml(author: string, authorUrl: string) {
        return this._buildLinkHtml(author, authorUrl);
    }

    // text and url come from the asset, so only http(s) urls become links
    _buildLinkHtml(text: string, url: string) {
        if (!isHttpUrl(url)) {
            return escapeHtml(text);
        }
        return `<a href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(text)}</a>`;
    }

    async _updateLicense(path?: string) {
        if (!this._assets) {
            return;
        }

        if (!this._licenseTypes) {
            this._licenseTypes = await editor.call('picker:store:licenses');
        }

        // Re-check after async operation since unlink() could have been called
        if (!this._assets) {
            return;
        }

        const licenses = this._assets.map((asset) => {
            return asset.get('license') && this._buildLicenseHtml(asset.get('license.id'));
        });

        if (licenses.length > 0) {
            let licenseHtml = licenses[0];
            for (const license of licenses) {
                if (license !== licenses[0]) {
                    licenseHtml = '...';
                    break;
                }
            }

            this._attributesInspector.getField('license').dom.innerHTML = licenseHtml;
        }

        const authors = this._assets.map((asset) => {
            return (
                asset.get('license') &&
                this._buildAuthorHtml(asset.get('license.author'), asset.get('license.authorUrl'))
            );
        });

        if (authors.length > 0) {
            let authorHtml = authors[0];
            for (const author of authors) {
                if (author !== authors[0]) {
                    authorHtml = '...';
                    break;
                }
            }

            this._attributesInspector.getField('author').dom.innerHTML = authorHtml;
        }
    }

    _updateOpenInViewerButton() {
        const allModel = this._assets.every((a) => isModelAsset(a));
        const allTexture = !allModel && this._assets.every((a) => isTextureAsset(a));
        this._btnOpenInViewer.hidden = !allModel && !allTexture;
    }

    // a font loads its descriptor and atlas itself, so their own preload does nothing — the font's
    // flag is the only one that decides, as it was when a font was a single asset. shown but disabled,
    // and it comes back as soon as the asset stops being a font's mirror
    _updatePreloadField() {
        const field = this._attributesInspector.getField('preload');
        if (!field) {
            return;
        }
        const isMirror = !!this._assets?.length && this._assets.every((a) => editor.call('fonts:isMirror', a));
        field.enabled = !isMirror;
        field.parent.class[isMirror ? 'add' : 'remove']('pcui-disabled');
    }

    _folderFlagField(flag: FolderFlag) {
        return this._attributesInspector.getField(flag === 'exclude' ? 'folderExclude' : 'folderPreload');
    }

    _isFolderSelection() {
        return !!this._assets?.length && this._assets.every((asset) => asset.get('type') === 'folder');
    }

    // only a selection of folders shows the folder flags, which follow the contents from then on
    _linkFolderFlags() {
        const folders = this._isFolderSelection();
        FOLDER_FLAGS.forEach((flag) => {
            this._folderFlagField(flag).parent.hidden = !folders;
        });
        if (!folders) {
            return;
        }

        const schedule = this._scheduleFolderFlagsRefresh.bind(this);
        this._assetEvents.push(editor.on('assets:add', schedule));
        this._assetEvents.push(editor.on('assets:remove', schedule));
        this._refreshFolderFlags();
    }

    // a bulk write sets many assets at once, so their events are folded into one re-read
    _scheduleFolderFlagsRefresh() {
        if (this._folderFlagsTimeout) {
            return;
        }
        this._folderFlagsTimeout = setTimeout(() => {
            this._folderFlagsTimeout = null;
            this._refreshFolderFlags();
        });
    }

    // shows each flag as ticked, unticked or mixed across the folders' contents, and disabled when
    // nothing inside takes it. listens on everything inside, so moving an asset or subfolder out, or
    // writing its flag from elsewhere, is picked up
    _refreshFolderFlags() {
        this._unbindFolderContentEvents();
        if (!this._isFolderSelection()) {
            return;
        }

        const schedule = this._scheduleFolderFlagsRefresh.bind(this);
        FOLDER_FLAGS.forEach((flag) => {
            const targets = editor.call('assets:folder:flagTargets', this._assets, flag) as Observer[];
            const field = this._folderFlagField(flag);

            this._refreshingFolderFlags = true;
            try {
                if (targets.length) {
                    field.values = targets.map((asset) => !!asset.get(flag));
                } else {
                    field.value = false;
                }
            } finally {
                this._refreshingFolderFlags = false;
            }
            field.enabled = targets.length > 0;
            field.parent.class[targets.length ? 'remove' : 'add']('pcui-disabled');

            targets.forEach((asset) => {
                this._folderContentEvents.push(asset.on(`${flag}:set`, schedule));
            });
        });

        // anything inside, subfolders too, can be moved out
        collectFolderTargets(this._assets, editor.call('assets:list') as Observer[], () => true).forEach((asset) => {
            this._folderContentEvents.push(asset.on('path:set', schedule));
        });
    }

    _unbindFolderContentEvents() {
        this._folderContentEvents.forEach((evt) => evt.unbind());
        this._folderContentEvents.length = 0;
    }

    _updateDownloadButton() {
        let disabled = false;
        let hidden = false;

        if (this._assets && this._assets[0].get('type') === 'cubemap') {
            let hasAllCubemapTextures = true;
            this._assets[0].get('data.textures').forEach((texture) => {
                if (texture === null) {
                    hasAllCubemapTextures = false;
                }
            });
            if (!hasAllCubemapTextures) {
                disabled = true;
            }
        }

        if (this._assets) {
            if (this._assets[0].get('type') === 'script' && this._projectSettings.get('useLegacyScripts')) {
                hidden = true;
            } else if (
                this._assets.length > 1 ||
                ['folder', 'sprite', 'render', 'template'].includes(this._assets[0].get('type'))
            ) {
                hidden = true;
            }
        }

        this._btnDownloadAsset.enabled = !disabled;
        this._btnDownloadAsset.hidden = hidden;
    }

    updatePreview() {
        Object.keys(this._typedAssetPreviews).forEach((assetPreviewKey) => {
            const assetPreview = this._typedAssetPreviews[assetPreviewKey];
            if (!assetPreview.hidden && typeof assetPreview.updatePreview === 'function') {
                assetPreview.updatePreview();
            }
        });
    }

    _updateAssetName(value: string) {
        if (!value) {
            this._setRenameError();
            return;
        }
        const error = editor.call('assets:rename', this._assets[0], value);
        if (error) {
            this._setRenameError(error);
        } else {
            this._setRenameError();
        }
    }

    _setRenameError(text = '') {
        const field = this._attributesInspector.getField('name');
        field.error = !!text;
        if (this._renameError) {
            this._renameError.text = text;
            this._renameError.hidden = !text;
        }
    }

    link(assets: Observer[]) {
        this.unlink();

        if (!assets || !assets.length) {
            return;
        }

        this._assets = assets;

        this._containerButtons.hidden = false;
        this._setRenameError();

        const legacyScripts = this._projectSettings.get('useLegacyScripts');

        this._attributesInspector.link(assets);

        this._attributesInspector.getField('source').values = assets.map((asset) => {
            return asset.get('source') ? 'no' : 'yes';
        });
        this._attributesInspector.getField('assets').values = assets.map((asset) => {
            return assets.length;
        });
        this._attributesInspector.getField('type').values = assets.map((asset) => {
            if (asset.get('type') === 'scene') {
                return 'source scene';
            }

            return asset.get('type');
        });
        this._updateFileSize();
        this._updateDates();
        this._updateLicense();

        assets.forEach((asset) => {
            this._assetEvents.push(asset.on('file.size:set', this._updateFileSize.bind(this)));
            this._assetEvents.push(asset.on('name:set', () => this._setRenameError()));
        });

        this._attributesInspector.getField('source_asset_id').values = assets.map((asset) => {
            const sourceAssetId = asset.get('source_asset_id');
            if (!sourceAssetId) {
                return 'none';
            }

            const sourceAsset = this._assetsList.get(sourceAssetId);
            return sourceAsset ? sourceAsset.get('name') : sourceAssetId;
        });

        this._assetTypes.forEach((assetType) => {
            // check if class exists
            const cls = assetInspectors.get(assetType);
            if (cls) {
                let shouldDisplayTypedInspector = true;
                assets.forEach((asset) => {
                    if (asset.get('type') !== assetType.toLowerCase() || asset.get('source')) {
                        shouldDisplayTypedInspector = false;
                    } else if (assetType === 'script' && legacyScripts) {
                        shouldDisplayTypedInspector = false;
                    }
                });
                if (shouldDisplayTypedInspector) {
                    this._typedAssetInspectors[assetType].link(assets);
                    this._typedAssetInspectors[assetType].hidden = false;
                } else {
                    this._typedAssetInspectors[assetType].hidden = true;
                }
            }
            if (assets.length === 1) {
                const clsSource = sourceAssetInspectors.get(assetType);
                if (clsSource) {
                    let shouldDisplayTypedInspector = true;
                    assets.forEach((asset) => {
                        if (
                            asset.get('type') !== assetType.toLowerCase() ||
                            !asset.get('source') ||
                            !asset.get('type') === 'scene'
                        ) {
                            shouldDisplayTypedInspector = false;
                        }
                    });
                    if (shouldDisplayTypedInspector) {
                        this._typedAssetInspectors[`${assetType}-source`].link(assets);
                        this._typedAssetInspectors[`${assetType}-source`].hidden = false;
                    } else {
                        this._typedAssetInspectors[`${assetType}-source`].hidden = true;
                    }
                }
                const clsPreview = assetInspectorPreviews.get(assetType);
                if (clsPreview) {
                    let shouldDisplayTypedInspector = true;
                    assets.forEach((asset) => {
                        if (asset.get('type') !== assetType.toLowerCase() || asset.get('source')) {
                            shouldDisplayTypedInspector = false;
                        }
                    });
                    if (shouldDisplayTypedInspector) {
                        this._typedAssetPreviews[assetType].link(assets);
                        this._typedAssetPreviews[assetType].hidden = false;
                    } else {
                        this._typedAssetPreviews[assetType].hidden = true;
                    }
                }
            }
        });

        // Determine if the Edit/View button should be displayed
        this._btnEditAsset.hidden = assets.length > 1 || !this._editableTypes[assets[0].get('type')];
        this._btnEditDropdown.hidden = this._btnEditAsset.hidden;

        // Determine the Download button state
        this._updateDownloadButton();

        // Determine the open in viewer button state
        this._updateOpenInViewerButton();

        // Determine whether preload is the font's to decide rather than this asset's
        this._updatePreloadField();

        if (assets[0].get('type') === 'cubemap') {
            this._updateDownloadButton.bind(this)();
            for (let ind = 0; ind < 6; ind++) {
                this._assetEvents.push(assets[0].on(`data.textures.${ind}:set`, this._updateDownloadButton.bind(this)));
            }
        }

        // Determine if the Edit sprite button should be displayed
        this._btnEditSprite.hidden = assets.length > 1 || !['sprite', 'textureatlas'].includes(assets[0].get('type'));

        Object.keys(HIDDEN_FIELDS).forEach((attribute) => {
            this._toggleAssetField(attribute);
        });
        this._toggleAssetField('loadingOrder');
        this._toggleAssetField('data.loadingType');

        // a folder's Exclude / Preload act on its contents
        this._linkFolderFlags();

        // Set source asset attribute link
        this._assetEvents.push(
            this._attributesInspector.getField('source_asset_id').on('click', this._onClickSourceAsset.bind(this))
        );
        // Set name in S3 on change
        this._assetEvents.push(
            this._attributesInspector.getField('name').on('change', this._updateAssetName.bind(this))
        );
        this._attributesInspector.getField('source_asset_id').class.add('pcui-selectable');

        this.hidden = false;
    }

    _toggleAssetField(attribute: string) {
        const legacyScripts = this._projectSettings.get('useLegacyScripts');

        const hiddenField = HIDDEN_FIELDS[attribute];

        let hiddenForAnyAsset = false;
        this._assets.forEach((asset) => {
            let assetType = asset.get('type');
            if (asset.get('source') === true) {
                assetType += '.source';
            }

            if ((attribute === 'license' || attribute === 'author') && !asset.get('license')) {
                hiddenForAnyAsset = true;
            }

            if (
                legacyScripts &&
                hiddenField &&
                hiddenField.includes('legacyScripts') &&
                asset.get('type') === 'script'
            ) {
                hiddenForAnyAsset = true;
            }

            if (
                hiddenField &&
                hiddenField.includes('notLegacyScripts') &&
                (asset.get('type') !== 'script' || !legacyScripts)
            ) {
                hiddenForAnyAsset = true;
            }

            if (hiddenField && hiddenField.includes(assetType)) {
                hiddenForAnyAsset = true;
            } else if (attribute === 'loadingOrder' || attribute === 'data.loadingType') {
                if (assetType !== 'script' || legacyScripts) {
                    hiddenForAnyAsset = true;
                }
            }
        });

        if (
            hiddenForAnyAsset ||
            (hiddenField && hiddenField.includes('multi') && this._assets.length > 1) ||
            (hiddenField && hiddenField.includes('single') && this._assets.length === 1)
        ) {
            this._attributesInspector.getField(attribute).parent.hidden = true;
        } else {
            this._attributesInspector.getField(attribute).parent.hidden = false;
        }
    }

    unlink() {
        super.unlink();
        this._setRenameError();

        if (!this._assets) {
            return;
        }

        this._containerButtons.hidden = true;

        this._assetEvents.forEach((evt) => evt.unbind());
        this._assetEvents.length = 0;

        this._unbindFolderContentEvents();
        if (this._folderFlagsTimeout) {
            clearTimeout(this._folderFlagsTimeout);
            this._folderFlagsTimeout = null;
        }

        this._assets = null;

        this._attributesInspector.unlink();

        this._assetTypes.forEach((assetType) => {
            const cls = assetInspectors.get(assetType);
            if (cls) {
                this._typedAssetInspectors[assetType].unlink();
                this._typedAssetInspectors[assetType].hidden = true;
            }
            const clsSource = sourceAssetInspectors.get(assetType);
            if (clsSource) {
                this._typedAssetInspectors[`${assetType}-source`].unlink();
                this._typedAssetInspectors[`${assetType}-source`].hidden = true;
            }
            const clsPreview = assetInspectorPreviews.get(assetType);
            if (clsPreview) {
                this._typedAssetPreviews[assetType].unlink();
                this._typedAssetPreviews[assetType].hidden = true;
            }
        });
    }
}

export { AssetInspector };
