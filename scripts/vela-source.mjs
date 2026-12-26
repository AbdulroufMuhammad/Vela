// Resolve `@luxalgo/vela` and `@luxalgo/vela/plugin` to this repo's own source, for the workspace
// packages that build on the public API: in the tests and the playground they then share the one
// copy of the registries the chart itself uses.
import { resolve } from 'node:path';

const SRC = resolve(import.meta.dirname, '../src');
const ENTRIES = { '@luxalgo/vela': 'index.ts', '@luxalgo/vela/plugin': 'plugin.ts' };

export function velaSource() {
    return {
        name: 'vela-source',
        enforce: 'pre',
        resolveId(id) {
            return Object.hasOwn(ENTRIES, id) ? resolve(SRC, ENTRIES[id]) : null;
        },
    };
}
