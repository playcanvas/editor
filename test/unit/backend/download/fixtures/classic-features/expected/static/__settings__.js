window.ASSET_PREFIX = "";
window.SCRIPT_PREFIX = "";
window.SCENE_PATH = "1.json";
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
    {'moduleName' : 'Lib', 'glueUrl' : 'files/assets/43/1/Lib.wasm.js', 'wasmUrl' : 'files/assets/42/1/Lib.wasm', 'fallbackUrl' : 'files/assets/44/1/Lib.js', 'preload' : true},
];
