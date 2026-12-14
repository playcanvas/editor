
import { loadModules } from "./__modules__.js";
import { CONTEXT_OPTIONS, ASSET_PREFIX, INPUT_SETTINGS, CONFIG_FILENAME, PRELOAD_MODULES, SCENE_PATH, SCRIPT_PREFIX, SCRIPTS } from "./__settings__.js";

// pc modules
import { AppBase, DEVICETYPE_WEBGL2, createGraphicsDevice, AppOptions, platform } from "playcanvas";

// input devices
import { Keyboard, Mouse, GamePads, TouchDevice, ElementInput } from "playcanvas";
        
// init opts
import { SoundManager, Lightmapper, BatchManager, XrManager } from "playcanvas";

// components
import { 
    RigidBodyComponentSystem,
    CollisionComponentSystem,
    JointComponentSystem,
    AnimationComponentSystem,
    AnimComponentSystem,
    ModelComponentSystem,
    RenderComponentSystem,
    CameraComponentSystem,
    LightComponentSystem,
    ScriptComponentSystem,
    SoundComponentSystem,
    AudioListenerComponentSystem,
    ParticleSystemComponentSystem,
    ScreenComponentSystem,
    ElementComponentSystem,
    ButtonComponentSystem,
    ScrollViewComponentSystem,
    ScrollbarComponentSystem,
    SpriteComponentSystem,
    LayoutGroupComponentSystem,
    LayoutChildComponentSystem,
    ZoneComponentSystem,
    GSplatComponentSystem
} from "playcanvas";

import {
    RenderHandler,
    AnimationHandler,
    AnimClipHandler,
    AnimStateGraphHandler,
    ModelHandler,
    MaterialHandler,
    TextureHandler,
    TextHandler,
    JsonHandler,
    AudioHandler,
    ScriptHandler,
    SceneHandler,
    CubemapHandler,
    HtmlHandler,
    CssHandler,
    ShaderHandler,
    HierarchyHandler,
    FolderHandler,
    FontHandler,
    BinaryHandler,
    TextureAtlasHandler,
    SpriteHandler,
    TemplateHandler,
    ContainerHandler,
    GSplatHandler
} from "playcanvas";


// template variants 
const LTC_MAT_1 = [{{settings.AREA_LIGHTS_LTC_MAT_1}}];
const LTC_MAT_2 = [{{settings.AREA_LIGHTS_LTC_MAT_2}}];

// variants
const canvas = pcBootstrap.createCanvas();
const app = new AppBase(canvas);

function initCSS() {
    if (document.head.querySelector) {
        // css media query for aspect ratio changes
        // TODO: Change these from private properties
        var css = `@media screen and (min-aspect-ratio: ${app._width}/${app._height}) {
            #application-canvas.fill-mode-KEEP_ASPECT {
                width: auto;
                height: 100%;
                margin: 0 auto;
            }
        }`;
        document.head.querySelector('style').innerHTML += css;
    }

    // Configure resolution and resize event
    if (canvas.classList) {
        canvas.classList.add(`fill-mode-${app.fillMode}`);
    }
}

function displayError(html) {
    const div = document.createElement('div');
    div.innerHTML = `<table style="background-color: #8CE; width: 100%; height: 100%;">
    <tr>
        <td align="center">
            <div style="display: table-cell; vertical-align: middle;">
                <div style="">${html}</div>
            </div>
        </td>
    </tr>
</table>`;
    document.body.appendChild(div);
}

function createLocalGraphicsDevice() {
    const deviceOptions = CONTEXT_OPTIONS ?? {};

    var LEGACY_WEBGL = 'webgl';
    var deviceTypes = [...deviceOptions.deviceTypes, LEGACY_WEBGL];

    const gpuLibPath = ASSET_PREFIX ? (ASSET_PREFIX.replace(/\/$/g, '') + '/') : '';

    // new graphics device creation function with promises
    const gfxOptions = {
        deviceTypes: deviceTypes,
        {{#settings.enableGlslTranspilation}}
        glslangUrl: gpuLibPath + 'glslang.js',
        twgslUrl: gpuLibPath + 'twgsl.js',
        {{/settings.enableGlslTranspilation}}
        powerPreference: deviceOptions.powerPreference,
        antialias: deviceOptions.antialias !== false,
        alpha: deviceOptions.alpha === true,
        preserveDrawingBuffer: !!deviceOptions.preserveDrawingBuffer
    };

    return createGraphicsDevice(canvas, gfxOptions)
}

function initApp(device) {
    try {
        var createOptions = new AppOptions();
        createOptions.graphicsDevice = device;

        createOptions.componentSystems = [
            RigidBodyComponentSystem,
            CollisionComponentSystem,
            JointComponentSystem,
            AnimationComponentSystem,
            AnimComponentSystem,
            ModelComponentSystem,
            RenderComponentSystem,
            CameraComponentSystem,
            LightComponentSystem,
            ScriptComponentSystem,
            SoundComponentSystem,
            AudioListenerComponentSystem,
            ParticleSystemComponentSystem,
            ScreenComponentSystem,
            ElementComponentSystem,
            ButtonComponentSystem,
            ScrollViewComponentSystem,
            ScrollbarComponentSystem,
            SpriteComponentSystem,
            LayoutGroupComponentSystem,
            LayoutChildComponentSystem,
            ZoneComponentSystem,
            GSplatComponentSystem
        ]

        createOptions.resourceHandlers = [
            RenderHandler,
            AnimationHandler,
            AnimClipHandler,
            AnimStateGraphHandler,
            ModelHandler,
            MaterialHandler,
            TextureHandler,
            TextHandler,
            JsonHandler,
            AudioHandler,
            ScriptHandler,
            SceneHandler,
            CubemapHandler,
            HtmlHandler,
            CssHandler,
            ShaderHandler,
            HierarchyHandler,
            FolderHandler,
            FontHandler,
            BinaryHandler,
            TextureAtlasHandler,
            SpriteHandler,
            TemplateHandler,
            ContainerHandler,
            GSplatHandler
        ]

        createOptions.elementInput = new ElementInput(canvas, {
            useMouse: INPUT_SETTINGS.useMouse,
            useTouch: INPUT_SETTINGS.useTouch
        });
        
        createOptions.keyboard = INPUT_SETTINGS.useKeyboard ? new Keyboard(window) : null;
        createOptions.mouse = INPUT_SETTINGS.useMouse ? new Mouse(canvas) : null;
        createOptions.gamepads = INPUT_SETTINGS.useGamepads ? new GamePads() : null;
        createOptions.touch = INPUT_SETTINGS.useTouch && platform.touch ? new TouchDevice(canvas) : null;
        createOptions.assetPrefix = ASSET_PREFIX ?? '';
        createOptions.scriptPrefix = SCRIPT_PREFIX ?? '';
        createOptions.scriptsOrder = SCRIPTS ?? [];
        createOptions.soundManager = new SoundManager();
        createOptions.lightmapper = Lightmapper;
        createOptions.batchManager = BatchManager;
        createOptions.xr = XrManager;

        app.init(createOptions);

        return true;

    } catch (e) {
        displayError('Could not initialize application. Error: ' + e);
        console.error(e);
        return false;
    }
}

function configure() {

    app.configure(CONFIG_FILENAME, (err) => {
        if (err) {
            console.error(err);
            return;
        }

        initCSS();

        if (LTC_MAT_1.length && LTC_MAT_2.length && app.setAreaLightLuts.length === 2) {
            app.setAreaLightLuts(LTC_MAT_1, LTC_MAT_2);
        }

        // do the first reflow after a timeout because of
        // iOS showing a squished iframe sometimes
        setTimeout(() => {
            pcBootstrap.reflow(app, canvas);
            pcBootstrap.reflowHandler = function () {
                pcBootstrap.reflow(app, canvas);
            };

            window.addEventListener('resize', pcBootstrap.reflowHandler, false);
            window.addEventListener('orientationchange', pcBootstrap.reflowHandler, false);

            app.preload(() => {
                app.scenes.loadScene(SCENE_PATH, (err) => {
                    if (err) {
                        console.error(err);
                        return;
                    }

                    app.start();
                })
            })
        });
    });
}

async function main() {
    try {
        const device = await createLocalGraphicsDevice();

        if (initApp(device)) {

            await loadModules(PRELOAD_MODULES, ASSET_PREFIX)
            configure();

        }

    } catch (e) {
        console.error('Device creation error:', e)
    }
}

main()

// The `pc.script.createLoadingScreen()` in `__loading__.js` is invoked immediately 
// when the module is imported. This depends upon the `app` object being defined.
// Therefore we must import the loading screen module after the `app` object is defined.
import("./__loading__.js");
