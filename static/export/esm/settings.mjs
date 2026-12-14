import { script } from 'playcanvas';

 
export const ASSET_PREFIX = "{{url.assetPrefix}}";
export const SCRIPT_PREFIX = "";
export const SCENE_PATH = "{{url.scene}}";

export const CONTEXT_OPTIONS = {
    'antialias': {{settings.antialias}},
    'alpha': {{settings.alpha}},
    'preserveDrawingBuffer': {{settings.preserveDrawingBuffer}},
    'deviceTypes': [{{settings.deviceTypes}}],
    'powerPreference': "{{settings.powerPreference}}"
};

export const SCRIPTS = [ {{ settings.scripts }} ];
export const CONFIG_FILENAME = "{{url.configPath}}";
export const INPUT_SETTINGS = {
    useKeyboard: {{settings.useKeyboard}},
    useMouse: {{settings.useMouse}},
    useGamepads: {{settings.useGamepads}},
    useTouch: {{settings.useTouch}}
};
export const PRELOAD_MODULES = [
    {{#preloadModules}}
    {{{module}}}
    {{/preloadModules}}
];
    
script.legacy = false;
