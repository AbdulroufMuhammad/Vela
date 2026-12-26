// Milestone 5.1: calls outlive the page, in a file on this computer.
import { expect, it } from 'vitest';
// @ts-expect-error -- the playground's server end, plain JavaScript
import { readCalls, saveCall } from '../../../scripts/track-record.mjs';
// @ts-expect-error -- needs Node's file system, plain JavaScript
import { withEnvFile } from '../../../test/env-file.mjs';

it('is kept in a file, where the last word on a call counts and a broken line harms no other', () => {
    withEnvFile('NONE', (root: string) => {
        const file = `${root}/new/calls.jsonl`;
        expect(readCalls(file)).toEqual([]);
        saveCall({ id: 'a', n: 1 }, file);
        saveCall({ id: 'b' }, file);
        saveCall({ id: 'a', n: 2 }, file);
        expect(saveCall({ n: 3 }, file)).toBe(false);
        expect(saveCall({ id: 'c', summary: 'x'.repeat(30_000) }, file)).toBe(false);
        expect(readCalls(file)).toEqual([{ id: 'a', n: 2 }, { id: 'b' }]);
    });
});
