# Project export statics

The files hosted's project download writes into every exported project, kept byte-for-byte so a local download matches a hosted one:

- `settings.js`, `start.js`, `modules.js`, `loading.js`, `style.css`, `serviceworker.js`, `esm/*.mjs` and `data/area-lights-lut.json`, the classic and ESM app templates
- `webgpu/*`, the glslang and twgsl shader compilers WebGPU builds include
- `pc-bootstrap.mjs`, the ESM canvas bootstrap
- `logo.png` stands in for hosted's loading logo, rendered at 252x29 from `static/img/play_text_252_white.svg`, the launch page's loading logo
