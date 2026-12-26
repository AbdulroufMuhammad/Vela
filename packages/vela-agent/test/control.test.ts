// @vitest-environment jsdom
// Milestone 2.7: another agent drives the chart and the analyst.
import { describe, expect, it, vi } from 'vitest';
import type { Vela } from '@luxalgo/vela';
import { analyze, ChartControl, scriptedModel, type AnalysisRun, type ControlHost, type ScriptedTurn } from '../src';
// @ts-expect-error -- the playground's server end, plain JavaScript
import { answer, isLocal } from '../../../scripts/vela-mcp.mjs';
import { chartOf, HOUR, T0 } from './harness';

const FINISH = { name: 'finish', args: { bias: 'neutral', confidence: 0.5, summary: 's', invalidation: 'i' } };
const line = (price: number) => ({ drawings: [{ type: 'hline', points: [{ price }], reason: 'r' }] });

/** Calls a tool and returns its value, or its error as text: what the other agent reads. */
function control(chart: Vela | null, turn: (i: number) => ScriptedTurn | Promise<ScriptedTurn> = () => ({ calls: [FINISH] }), over: Partial<ControlHost> = {}) {
    let run: AnalysisRun | null = null;
    const c = new ChartControl({
        chart: () => chart,
        analyze: (task) => (run = analyze({ chart: chart!, task, model: scriptedModel((_m, i) => turn(i)) })),
        analysis: () => run,
        waitMs: 40,
        ...over,
    });
    return async (name: string, args: unknown = {}): Promise<unknown> => {
        const out = await c.call(name, JSON.stringify(args));
        return out.ok ? out.value : out.error;
    };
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
        expect(await use('discard_changes', { of: 'mine' })).toEqual({ discarded: 'mine' });
        expect(chart.drawings.all().map((d) => d.anchors[0]!.price)).toEqual([120, 150]);
        expect(chart.indicators()).toEqual([]);
    });

    it('reports each call to the host, and says so when there is no chart', async () => {
        const onEvent = vi.fn();
        expect(await control(null)('get_market')).toContain('no chart yet');
        await control(await chartOf(), undefined, { onEvent })('get_market');
        expect(onEvent.mock.calls.map(([e]) => [e.type, e.name, e.ok])).toEqual([
            ['call', 'get_market', undefined],
            ['result', 'get_market', true],
        ]);
    });
});

describe('driving the analyst', () => {
    it('starts it, corrects what it drew, and discards it', async () => {
        const chart = await chartOf();
        const use = control(chart, (i) => ({ calls: [i === 0 ? { name: 'draw', args: line(150) } : FINISH] }), { waitMs: 5000 });
        expect(await use('check_analysis')).toContain('start_analysis');
        expect(await use('start_analysis', { task: 'x' })).toMatchObject({ status: 'completed', conclusion: { bias: 'neutral' }, steps_so_far: ['draw', 'finish'] });
        const { id } = chart.drawings.all()[0]!;
        expect(await use('update_drawing', { id, points: [{ price: 155 }] })).toMatchObject({ id });
        expect(chart.drawings.all()[0]!.anchors[0]!.price).toBe(155);
        await use('discard_changes', { of: 'analysis' });
        expect(chart.drawings.all()).toEqual([]);
    });

    it('answers "running" when it takes long, keeps its hands off meanwhile, and can stop it', async () => {
        const chart = await chartOf();
        const use = control(chart, () => new Promise((r) => setTimeout(() => r({ calls: [FINISH] }), 400)));
        expect(await use('start_analysis')).toMatchObject({ status: 'running' });
        expect(await use('draw', line(150))).toContain('An analysis is running');
        expect(await use('start_analysis')).toContain('An analysis is running');
        expect(await use('get_market')).toMatchObject({ symbol: 'AAA' });
        expect(await use('stop_analysis')).toMatchObject({ status: 'stopped' });
        await vi.waitFor(async () => expect(await use('draw', line(150))).toHaveProperty('drawings'));
    });
});

describe('the MCP address', () => {
    const call = vi.fn();
    const host = { guide: 'G', specs: new ChartControl({ chart: () => null } as unknown as ControlHost).specs(), call };
    const ask = async (method: string, params?: unknown) => (await answer({ jsonrpc: '2.0', id: 7, method, params }, host)) as { result?: unknown; error?: unknown };

    it('shakes hands and lists every tool with its schema', async () => {
        expect((await ask('initialize', { protocolVersion: '2025-06-18' })).result).toMatchObject({ protocolVersion: '2025-06-18', capabilities: { tools: {} }, instructions: 'G' });
        expect((await ask('initialize', { protocolVersion: '1999-01-01' })).result).toMatchObject({ protocolVersion: '2025-11-25' });
        expect(await answer({ jsonrpc: '2.0', method: 'notifications/initialized' }, host)).toBeNull();
        const { tools } = (await ask('tools/list')).result as { tools: Array<{ name: string; inputSchema: { type: string } }> };
        expect(tools.map((t) => t.name)).toEqual(expect.arrayContaining(['draw', 'screenshot', 'start_analysis']));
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
