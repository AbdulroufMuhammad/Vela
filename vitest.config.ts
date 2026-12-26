import { defineConfig } from 'vitest/config';
import { velaSource } from './scripts/vela-source.mjs';
import { velaUiSource } from './scripts/vela-ui-source.mjs';

export default defineConfig({
    plugins: [velaUiSource(), velaSource()],
    test: {
        // `.mjs` tests cover the framework-free playground modules (plain JS, outside the
        // TS build) — e.g. the keyboard-shortcut policy in `playground/modules/shortcuts-core.js`.
        include: ['src/**/*.test.ts', 'test/**/*.test.ts', 'test/**/*.test.mjs', 'packages/vela-agent/test/**/*.test.ts'],
        environment: 'node',
    },
});
