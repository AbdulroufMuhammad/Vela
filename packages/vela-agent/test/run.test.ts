// @vitest-environment jsdom
// Milestone 2.4: a whole analysis, on a real chart, by a scripted model.
import { describe, expect, it, vi } from 'vitest';
import type { Vela } from '@luxalgo/vela';
import { analyze, ModelError, scriptedModel, type AnalyzeOptions, type ModelMessage, type RunEvent, type ScriptedTurn } from '../src';
import { isoTime } from '../src/tools/format';
import { candles, chartOf, HOUR, T0, uptrend } from './harness';

const FINISH = { name: 'finish', args: { bias: 'bullish', confidence: 0.6, summary: 'Up.', invalidation: 'below 160' } };
const line = (price: number, reason = 'level') => ({ name: 'draw', args: { drawings: [{ type: 'hline', points: [{ price }], reason }] } });
const script = (...turns: ScriptedTurn[]) => scriptedModel((_m, i) => turns[i] ?? { calls: [FINISH] });
const start = (chart: Vela, turns: ScriptedTurn[], over: Partial<AnalyzeOptions> = {}) => analyze({ chart, model: script(...turns), ...over });
const state = (chart: Vela) => ({ drawings: chart.drawings.all(), indicators: chart.indicators().map((i) => i.nativeType), market: chart.market, style: chart.renderer.get('priceStyle') });

/** Every call answered once, right after its message: what both providers insist on. */
function wellFormed(messages: readonly ModelMessage[]): void {
    messages.forEach((m, i) => {
        if (m.role !== 'assistant') return;
        const next = messages.slice(i + 1, i + 1 + m.calls.length);
        expect(next.map((r) => (r.role === 'tool' ? r.callId : r.role))).toEqual(m.calls.map((c) => c.id));
    });
}

describe('a run', () => {
    it('measures, draws from what it measured, concludes, and undoes in one step', async () => {
        const chart = await chartOf();
        const before = chart.drawings.undoSteps;
        const events: RunEvent[] = [];
        const model = scriptedModel((messages, turn): ScriptedTurn => {
            const results = messages.filter((m) => m.role === 'tool').map((m) => JSON.parse(m.text));
            if (turn === 0) return { reasoning: 'Look first.', calls: [{ name: 'get_market' }, { name: 'measure_market' }] };
            if (turn === 1) return { calls: [{ name: 'find_swings' }, { name: 'find_levels' }] };
            if (turn === 2) {
                const lows = results[2].swings.filter((s: { kind: string }) => s.kind === 'low').slice(-2);
                return { text: `It is a ${results[1].regime}.`, calls: [{ name: 'draw', args: { drawings: [{ type: 'trendline', points: lows.map(({ time, price }: { time: string; price: number }) => ({ time, price })), extend: 'right', reason: 'Rising lows' }] } }] };
            }
            if (turn === 3) return { calls: [line(170)] };
            return { calls: [FINISH] };
        });
        const run = analyze({ chart, model, task: 'Trend?', onEvent: (e) => events.push(e) });
        expect(run.status).toBe('running');
        expect(await run.done).toBe(run);
        expect(run).toMatchObject({ status: 'completed', conclusion: { bias: 'bullish', levels: [] }, usage: { input: 500, output: 50 } });
        expect(chart.drawings.all().map((d) => [d.type, d.origin?.reason])).toEqual([['trendline', 'Rising lows'], ['hline', 'level']]);
        expect(run.drawings).toHaveLength(2);
        expect(run.messages[0]).toEqual({ role: 'user', text: 'Trend?' });
        wellFormed(run.messages);
        expect(events.filter((e) => e.type === 'text')).toEqual([{ type: 'text', text: 'It is a trend_up.' }]);
        expect(events.filter((e) => e.type === 'result').every((e) => e.ok)).toBe(true);
        expect(events[events.length - 1]).toEqual({ type: 'end', status: 'completed', note: 'Done.' });
        expect(chart.drawings.undoSteps).toBe(before + 1);
        chart.drawings.undo();
        expect(chart.drawings.all()).toEqual([]);
    });

    it('gets its mistakes back as errors it can correct', async () => {
        const chart = await chartOf();
        const run = await start(chart, [{ calls: [line(99999), { name: 'nope' }, { name: 'draw', args: '{"drawings": [' }] }, { calls: [line(170)] }]).done;
        expect(run.status).toBe('completed');
        expect(run.messages.filter((m) => m.role === 'tool' && m.failed).map((m) => (m as { text: string }).text)).toEqual([
            expect.stringContaining('far off the chart'),
            expect.stringContaining('no tool'),
            expect.stringContaining('not valid JSON'),
        ]);
        expect(chart.drawings.all()).toHaveLength(1);
    });

    it('goes on from an earlier run and may change what that one drew', async () => {
        const chart = await chartOf();
        const first = await start(chart, [{ calls: [line(170)] }]).done;
        first.keep();
        const id = first.drawings[0]!;
        const before = state(chart);
        const second = start(chart, [{ calls: [{ name: 'update_drawing', args: { id, points: [{ price: 175 }] } }, line(150)] }], { history: first.messages, task: 'Move it' });
        await second.done;
        wellFormed(second.messages);
        expect(chart.drawings.all().map((d) => d.anchors[0]!.price)).toEqual([175, 150]);
        await second.discard();
        expect(state(chart)).toEqual(before);
    });
});

describe('taking it back', () => {
    it('discard leaves the chart exactly as it was, the user\'s work and later changes included', async () => {
        const chart = await chartOf({ 'AAA 60': uptrend(), 'AAA 240': candles(120, (i) => 100 + i, 1, 4 * HOUR) });
        chart.drawings.add('hline', { anchors: [{ time: T0 + HOUR, price: 120 }] });
        chart.addNativeIndicator('rsi');
        const before = state(chart);
        const run = start(chart, [
            { calls: [{ name: 'add_indicator', args: { type: 'macd' } }, { name: 'switch_market', args: { timeframe: '240' } }, { name: 'set_chart_style', args: { style: 'line' } }, line(150), line(160)] },
        ]);
        await run.done;
        expect(run.status).toBe('completed');
        expect(state(chart)).not.toEqual(before);
        const later = chart.drawings.add('vline', { anchors: [{ time: T0 + HOUR, price: 1 }] })!.serialize();
        await run.discard();
        expect(state(chart)).toEqual({ ...before, drawings: [...before.drawings, later] });
        chart.drawings.undo();
        expect(chart.drawings.all()).toHaveLength(4);
    });

    it('brings back an earlier drawing the run removed', async () => {
        const chart = await chartOf();
        const first = await start(chart, [{ calls: [line(170)] }]).done;
        const { id: _id, createdAt: _at, ...was } = chart.drawings.all()[0]!;
        const second = start(chart, [{ calls: [{ name: 'remove_drawings', args: { ids: [first.drawings[0]] } }] }]);
        await second.done;
        expect(chart.drawings.all()).toEqual([]);
        await second.discard();
        expect(chart.drawings.all()).toMatchObject([was]);
    });

    it('kept work stays, and a discard mid-run stops it first', async () => {
        const chart = await chartOf();
        const kept = await start(chart, [{ calls: [line(170)] }]).done;
        kept.keep();
        await kept.discard();
        expect(chart.drawings.all()).toHaveLength(1);
        const model = scriptedModel((_m, i) => (i === 0 ? { calls: [line(150)] } : new Promise((r) => setTimeout(() => r({ calls: [line(160)] }), 60))));
        const run = analyze({ chart, model });
        await vi.waitFor(() => expect(chart.drawings.all()).toHaveLength(2));
        await run.discard();
        expect(run.status).toBe('stopped');
        expect(chart.drawings.all()).toHaveLength(1);
    });
});

describe('how a run ends', () => {
    it('one at a time on a chart', async () => {
        const chart = await chartOf();
        const run = start(chart, []);
        expect(() => start(chart, [])).toThrow('already running');
        await run.done;
        await start(chart, []).done;
    });

    it('stop() ends it, with every call answered so that it can be continued', async () => {
        const chart = await chartOf();
        const run = start(chart, [{ calls: [line(150), line(160), line(170)] }], { onEvent: (e) => e.type === 'result' && run.stop() });
        await run.done;
        expect(run.status).toBe('stopped');
        expect(chart.drawings.all()).toHaveLength(1);
        wellFormed(run.messages);
    });

    it.each([
        ['turns', { turns: 3 }, '3 turns'],
        ['calls', { calls: 4 }, '4 tool calls'],
        ['tokens', { tokens: 300 }, '300 tokens'],
    ])('at its limit of %s', async (_what, limits, note) => {
        const chart = await chartOf();
        const run = await analyze({ chart, model: scriptedModel(() => ({ calls: [{ name: 'get_market' }, { name: 'find_levels' }] })), limits }).done;
        expect(run.status).toBe('limit');
        expect(run.note).toContain(note);
        wellFormed(run.messages);
    });

    it('at its time limit, even while the model is silent', async () => {
        const chart = await chartOf();
        const model = { model: 'slow', complete: ({ signal }: { signal: AbortSignal }) => new Promise<never>((_, no) => signal.addEventListener('abort', () => no(new ModelError('aborted', 'Stopped.')))) };
        const run = await analyze({ chart, model, limits: { seconds: 0.05 } }).done;
        expect(run).toMatchObject({ status: 'limit', note: expect.stringContaining('time limit') });
    });

    it('is told before the end that it is near its limit', async () => {
        const chart = await chartOf();
        const model = scriptedModel((m) => (m.some((x) => x.role === 'user' && x.text.includes('close to the limit')) ? { calls: [FINISH] } : { calls: [{ name: 'get_market' }] }));
        expect((await analyze({ chart, model, limits: { turns: 5 } }).done).status).toBe('completed');
    });

    it('when the user moves the chart to another market', async () => {
        const chart = await chartOf({ 'AAA 60': uptrend(), 'BBB 60': uptrend() });
        const model = scriptedModel(async (_m, i) => {
            if (i === 1) await chart.setMarket({ symbol: 'BBB' });
            return { calls: [line(150)] };
        });
        const run = await analyze({ chart, model }).done;
        expect(run).toMatchObject({ status: 'stopped', note: expect.stringContaining('another market') });
        expect(run.drawings).toHaveLength(1);
        wellFormed(run.messages);
    });

    it('when the model keeps repeating a refused call, fails, refuses, or never concludes', async () => {
        const chart = await chartOf();
        const again = await analyze({ chart, model: scriptedModel(() => ({ calls: [line(99999)] })) }).done;
        expect(again).toMatchObject({ status: 'failed', note: expect.stringContaining('3 times') });
        const broken = await analyze({ chart, model: { model: 'x', complete: () => Promise.reject(new ModelError('balance', 'No balance left.', 402)) } }).done;
        expect(broken).toMatchObject({ status: 'failed', note: 'No balance left.' });
        expect(await start(chart, [{ text: 'No.', stop: 'refused' }]).done).toMatchObject({ status: 'failed' });
        const talk = await analyze({ chart, model: scriptedModel(() => ({ text: 'It goes up.' })) }).done;
        expect(talk).toMatchObject({ status: 'failed', note: expect.stringContaining('without a conclusion') });
        expect((await start(chart, [{ text: 'It goes up.' }]).done).status).toBe('completed');
        expect(chart.drawings.all()).toEqual([]);
    });

    it('a cut-off answer runs none of its calls', async () => {
        const chart = await chartOf();
        const run = await start(chart, [{ calls: [line(150)], stop: 'length' }]).done;
        expect(run.status).toBe('completed');
        expect(chart.drawings.all()).toEqual([]);
        wellFormed(run.messages);
    });

    it('sees no candle a replay is hiding', async () => {
        const chart = await chartOf();
        const cursor = T0 + 120 * HOUR;
        await chart.replay.start({ from: cursor });
        const run = await start(chart, [{ calls: ['get_market', 'measure_market', 'get_candles', 'find_swings', 'find_levels'].map((name) => ({ name })).concat([{ name: 'add_indicator', args: { type: 'rsi' } } as never]) }]).done;
        expect(run.status).toBe('completed');
        const said = run.messages.map((m) => (m.role === 'tool' ? m.text : '')).join();
        const times = said.match(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}Z/g)!.map((t) => Date.parse(t));
        expect(said).toContain(isoTime(cursor));
        expect(Math.max(...times)).toBe(cursor);
    });
});
