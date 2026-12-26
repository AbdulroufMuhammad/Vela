// @vitest-environment jsdom
// Milestone 2.7: another agent drives the chart.
import { describe, expect, it, vi } from 'vitest';
import type { Vela } from '@luxalgo/vela';
import { ChartControl, type ControlHost } from '../src';
// @ts-expect-error -- the playground's server end, plain JavaScript
import { answer, isLocal } from '../../../scripts/vela-mcp.mjs';
import { chartOf, HOUR, T0 } from './harness';

const line = (price: number) => ({ drawings: [{ type: 'hline', points: [{ price }], reason: 'r' }] });

/** Calls a tool and returns its value, or its error as text: what the other agent reads. */
function control(chart: Vela | null, over: Partial<ControlHost> = {}) {
    const c = new ChartControl({ chart: () => chart, ...over });
    const use = async (name: string, args: unknown = {}): Promise<unknown> => {
        const out = await c.call(name, JSON.stringify(args));
        return out.ok ? out.value : out.error;
    };
    return Object.assign(use, { begin: () => c.begin() });
}

describe('driving the chart', () => {
    it("draws, takes back only its own changes, and leaves the user's", async () => {
        const chart = await chartOf();
        const user = chart.drawings.add('hline', { anchors: [{ time: T0 + HOUR, price: 120 }] })!.id;
        const use = control(chart);
        await use('draw', line(150));
        expect(await use('keep_changes')).toEqual({ kept: true });
        await use('draw', line(160));
        await use('add_indicator', { type: 'rsi' });
        expect(chart.drawings.all()).toHaveLength(3);
        expect(await use('remove_drawings', { ids: [user] })).toContain("the user's");
        expect(await use('discard_changes')).toEqual({ discarded: true });
        expect(chart.drawings.all().map((d) => d.anchors[0]!.price)).toEqual([120, 150]);
        expect(chart.indicators()).toEqual([]);
    });

    it('reports each call to the host, and says so when there is no chart', async () => {
        const onEvent = vi.fn();
        expect(await control(null)('get_market')).toContain('no chart yet');
        await control(await chartOf(), { onEvent })('get_market');
        expect(onEvent.mock.calls.map(([e]) => [e.type, e.name, e.ok])).toEqual([
            ['call', 'get_market', undefined],
            ['result', 'get_market', true],
        ]);
    });
});

describe('turns', () => {
    it('each one is taken back on its own, down to what it changed of an earlier one', async () => {
        const chart = await chartOf();
        const use = control(chart);
        const prices = () => chart.drawings.all().map((d) => d.anchors[0]!.price);
        const first = use.begin();
        expect(first.changes()).toBe(0);
        await use('draw', line(150));
        const second = use.begin();
        await use('update_drawing', { id: chart.drawings.all()[0]!.id, points: [{ price: 155 }] });
        await use('draw', line(160));
        await use('add_indicator', { type: 'rsi' });
        expect([first.changes(), second.changes()]).toEqual([1, 3]);
        await second.discard();
        expect(prices()).toEqual([150]);
        expect(chart.indicators()).toEqual([]);
        expect([first.changes(), second.changes()]).toEqual([1, 0]);
        await first.discard();
        expect(prices()).toEqual([]);
    });

    it('while the host is busy, reads and changes nothing', async () => {
        const chart = await chartOf();
        let busy: string | null = 'The analyst is at work.';
        const use = control(chart, { busy: () => busy });
        expect(await use('draw', line(150))).toBe(busy);
        expect(await use('get_market')).toMatchObject({ symbol: 'AAA' });
        busy = null;
        expect(await use('draw', line(150))).toHaveProperty('drawings');
    });
});

describe('the MCP address', () => {
    const call = vi.fn();
    const host = { guide: 'G', specs: new ChartControl({ chart: () => null }).specs(), call };
    const ask = async (method: string, params?: unknown) => (await answer({ jsonrpc: '2.0', id: 7, method, params }, host)) as { result?: unknown; error?: unknown };

    it('shakes hands and lists every tool with its schema', async () => {
        expect((await ask('initialize', { protocolVersion: '2025-06-18' })).result).toMatchObject({ protocolVersion: '2025-06-18', capabilities: { tools: {} }, instructions: 'G' });
        expect((await ask('initialize', { protocolVersion: '1999-01-01' })).result).toMatchObject({ protocolVersion: '2025-11-25' });
        expect(await answer({ jsonrpc: '2.0', method: 'notifications/initialized' }, host)).toBeNull();
        const { tools } = (await ask('tools/list')).result as { tools: Array<{ name: string; inputSchema: { type: string } }> };
        expect(tools.map((t) => t.name)).toEqual(expect.arrayContaining(['draw', 'screenshot', 'read_timeframes']));
        expect(tools.every((t) => t.inputSchema.type === 'object')).toBe(true);
        expect((await ask('nope')).error).toMatchObject({ code: -32601 });
    });

    it('passes a call on, and its answer, error or picture back', async () => {
        call.mockResolvedValueOnce({ ok: true, value: { a: 1 } })
            .mockResolvedValueOnce({ ok: false, error: 'No.' })
            .mockResolvedValueOnce({ ok: true, value: { image: 'data:image/png;base64,QUJD' } });
        expect((await ask('tools/call', { name: 'draw', arguments: { x: 1 } })).result).toEqual({ content: [{ type: 'text', text: '{"a":1}' }] });
        expect(call).toHaveBeenCalledWith('draw', '{"x":1}');
        expect((await ask('tools/call', { name: 'draw' })).result).toEqual({ content: [{ type: 'text', text: 'No.' }], isError: true });
        expect((await ask('tools/call', { name: 'screenshot' })).result).toEqual({ content: [{ type: 'image', mimeType: 'image/png', data: 'QUJD' }] });
    });

    it('is for programs on this computer: not for web pages, other names or other machines', () => {
        const from = (headers: object, remoteAddress = '127.0.0.1') => isLocal({ headers: { host: 'localhost:5190', ...headers }, socket: { remoteAddress } });
        expect(from({})).toBe(true);
        expect(from({}, '::ffff:127.0.0.1')).toBe(true);
        expect(from({ origin: 'http://localhost:5190' })).toBe(false);
        expect(from({ host: 'evil.test:5190' })).toBe(false);
        expect(from({}, '192.168.1.9')).toBe(false);
    });
});
