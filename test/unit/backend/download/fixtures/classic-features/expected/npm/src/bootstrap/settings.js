window.ASSET_PREFIX = "";
window.SCRIPT_PREFIX = "";
window.SCENE_PATH = "scenes/lit.json";
window.CONTEXT_OPTIONS = {
    'antialias': true,
    'alpha': false,
    'preserveDrawingBuffer': false,
    'deviceTypes': [`webgpu`, `webgl2`, `webgl1`],
    'powerPreference': "high-performance"
};
window.SCRIPTS = [ 43, 44 ];
window.CONFIG_FILENAME = "config.json";
window.INPUT_SETTINGS = {
    useKeyboard: true,
    useMouse: true,
    useGamepads: false,
    useTouch: true
};
pc.script.legacy = true;
window.PRELOAD_MODULES = [
    {'moduleName' : 'Lib', 'glueUrl' : 'assets/Modules/Lib.wasm.js', 'wasmUrl' : 'assets/Modules/Lib.wasm', 'fallbackUrl' : 'assets/Modules/Lib.js', 'preload' : true},
];
