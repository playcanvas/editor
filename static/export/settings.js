window.ASSET_PREFIX = "";
window.SCRIPT_PREFIX = "";
window.SCENE_PATH = "{{url.scene}}";
window.CONTEXT_OPTIONS = {
    'antialias': {{settings.antialias}},
    'alpha': {{settings.alpha}},
    'preserveDrawingBuffer': {{settings.preserveDrawingBuffer}},
    'deviceTypes': [{{settings.deviceTypes}}],
    'powerPreference': "{{settings.powerPreference}}"
};
window.SCRIPTS = [ {{ settings.scripts }} ];
window.CONFIG_FILENAME = "config.json";
window.INPUT_SETTINGS = {
    useKeyboard: {{settings.useKeyboard}},
    useMouse: {{settings.useMouse}},
    useGamepads: {{settings.useGamepads}},
    useTouch: {{settings.useTouch}}
};
pc.script.legacy = {{settings.useLegacyScripts}};
window.PRELOAD_MODULES = [
    {{#preloadModules}}
    {{{module}}}
    {{/preloadModules}}
];
