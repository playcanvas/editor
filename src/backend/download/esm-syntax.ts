import { JSDocParser } from '@playcanvas/attribute-parser';

// the parser's environment wants the core global types, though a syntax check never reads them, and
// the init only takes a `.d.ts` url
const PARSER_LIB = `data:,${encodeURIComponent(
    ['Array<T>', 'Boolean', 'Function', 'IArguments', 'Number', 'Object', 'RegExp', 'String']
        .map((t) => `interface ${t} {}`)
        .join('\n')
)}//.d.ts`;

// the parser requires the engine's types file, which a syntax check doesn't read
const ENGINE_TYPES: [string, string] = ['/playcanvas.d.ts', 'export {};'];

/**
 * Parses esm scripts with the attribute parser hosted's rollup plugin runs. The build serves this
 * module on its own, so the parser stays out of the backend bundles.
 *
 * @param modules - Each script's path and source.
 * @returns The syntax errors, and the program to read the scripts' syntax trees from.
 */
export const parseScripts = async (modules: [string, string][]) => {
    const parser = await new JSDocParser().init(PARSER_LIB);
    const errors = parser.updateProgram([...modules, ENGINE_TYPES]);
    return { errors, program: parser.program };
};
