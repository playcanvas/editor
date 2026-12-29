import type * as Binding from './binding';

// esbuild's IIFE global, available to the ESM footer in the same module.
declare global {
    const TimelineCore: typeof Binding;
}
