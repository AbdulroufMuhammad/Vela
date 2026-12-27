// Milestone 7.1: the test spends no more analyses than it may, and cannot pick among answers.
import { describe, expect, it } from 'vitest';
// @ts-expect-error -- the playground's server end, plain JavaScript
import { ReplayLedger } from '../../../scripts/replay-test.mjs';
// @ts-expect-error -- needs Node's file system, plain JavaScript
import { withEnvFile } from '../../../test/env-file.mjs';

describe('the ledger', () => {
    const step = { type: 'call', id: '1', name: 'get_market', args: {} };
    it('stops at the limit, with those under way counted, and survives a restart', () => {
        withEnvFile('NONE', (root: string) => {
            const ledger = new ReplayLedger(`${root}/new`, 2);
            expect(ledger.admit('../x')).toContain('not a case');
            expect(ledger.admit('a')).toBeNull();
            expect(ledger.admit('b')).toBeNull();
            expect(ledger.admit('c')).toContain('used its 2');
            ledger.hear('a', { type: 'end', ok: false }); // never got to a step: its place is free again
            expect(ledger.admit('c')).toBeNull();
            for (const id of ['b', 'c']) for (const e of [step, step, { type: 'end', ok: true }]) ledger.hear(id, e);
            const later = new ReplayLedger(`${root}/new`, 2);
            expect(later.admit('d')).toContain('used its 2');
            expect([...later.read().keys()]).toEqual(['b', 'c']);
        });
    });

    it('gives a case one try and keeps its first answer', () => {
        withEnvFile('NONE', (root: string) => {
            const ledger = new ReplayLedger(root);
            expect(ledger.save({ id: 'a', said: { bias: 'bullish' } })).toBe(false); // never begun
            ledger.admit('a');
            ledger.hear('a', step);
            ledger.hear('a', { type: 'end', ok: true });
            expect(ledger.save({ id: 'a', said: { bias: 'bullish' } })).toBe(true);
            expect(ledger.save({ id: 'a', said: { bias: 'bearish' } })).toBe(false);
            expect(ledger.admit('a')).toContain('already');
            expect(ledger.read().get('a')).toMatchObject({ begun: expect.any(Number), said: { bias: 'bullish' } });
        });
    });
});
