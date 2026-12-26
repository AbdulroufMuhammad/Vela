// Node's part of twelve-data-relay.test.ts: the type check runs without Node's types.
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/** Runs `check(folder, write)` in a new folder, with the variable unset; `write` makes its .env.local. */
export function withEnvFile(name, check) {
    const root = mkdtempSync(join(tmpdir(), 'vela-env-'));
    const before = process.env[name];
    delete process.env[name];
    try {
        check(root, (text) => writeFileSync(join(root, '.env.local'), text));
    } finally {
        if (before !== undefined) process.env[name] = before;
    }
}
