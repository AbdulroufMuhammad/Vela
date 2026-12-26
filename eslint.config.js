import tseslint from 'typescript-eslint';

/**
 * Architectural boundary guard (the maintainability contract):
 *  - `pinets` is BANNED outright. Vela ships no scripting engine: Pine Script lives in
 *    the `@luxalgo/vela-pinets` addon, which is AGPL-3.0 (as `pinets` is) — importing it
 *    here would pull that license onto this Apache-2.0 package. Engines plug in through
 *    the `ScriptingEngine` port instead (see docs/contributing/adding-an-engine.md).
 *  - `lightweight-charts` is a TEMPORARY type-only devDependency (legacy shared types);
 *    no new import of it is allowed anywhere — it is being replaced by Vela's own types.
 */
export default tseslint.config(
    {
        files: ['src/**/*.ts', 'packages/*/src/**/*.ts'],
        languageOptions: {
            parser: tseslint.parser,
        },
        rules: {
            'no-restricted-imports': [
                'error',
                {
                    paths: [
                        { name: 'pinets', message: 'Vela carries no Pine code. `pinets` is AGPL-3.0 and lives in the @luxalgo/vela-pinets addon; plug an engine in through the ScriptingEngine port instead.' },
                    ],
                },
            ],
        },
    },
    // The analyst drives the chart the way any host app does: through the published API. A tool
    // that needs more is a hole in that API to raise, not a reason to reach into the core.
    {
        files: ['packages/vela-agent/src/**/*.ts'],
        languageOptions: {
            parser: tseslint.parser,
        },
        rules: {
            'no-restricted-imports': [
                'error',
                {
                    patterns: [
                        {
                            regex: '^(?!\\.{1,2}/|@luxalgo/vela$|@luxalgo/vela/plugin$)',
                            message: 'vela-agent imports only its own files and the public API: `@luxalgo/vela` (types) and `@luxalgo/vela/plugin`.',
                        },
                        { regex: '(^|/)\\.\\./.*(src|dist)/', message: 'vela-agent reaches Vela through `@luxalgo/vela`, never through its source files.' },
                    ],
                },
            ],
        },
    },
    // Its chat panel alone is drawn with the kit; the analyst itself runs without a page.
    {
        files: ['packages/vela-agent/src/panel/**/*.ts'],
        rules: {
            'no-restricted-imports': [
                'error',
                {
                    patterns: [
                        {
                            regex: '^(?!\\.{1,2}/|@luxalgo/vela$|@luxalgo/vela/plugin$|@luxalgo/vela-ui/[a-z-]+$)',
                            message: 'The analyst panel imports only its package, the public API and the kit.',
                        },
                    ],
                },
            ],
        },
    },
);
