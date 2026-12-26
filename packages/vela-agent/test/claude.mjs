import { mkdtempSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

export const fakeClaude = {
    command: resolve(import.meta.dirname, 'fake-claude.mjs'),
    repo: resolve(import.meta.dirname, '../../..'),
    folder: () => mkdtempSync(join(tmpdir(), 'vela-claude-')),
    files: (dir) => readdirSync(dir),
};
