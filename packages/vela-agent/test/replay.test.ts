// @vitest-environment jsdom
// Milestones 7.1 and 7.2: past charts without their future, and a fair comparison on them.
import { describe, expect, it } from 'vitest';
import type { DataProvider, OHLCV } from '@luxalgo/vela';
import { VelaWorkspace } from '../../../src/workspace';
import { TrackRecord, type Call } from '../src';
import { judgeCase, replayCases, scoredSpan, sealed, spread, standings, type ReplayCase } from '../src/replay';
import { candles, chartOf, contextOf, HOUR, ok, T0 } from './harness';

const DAY = 24 * HOUR;
/** Every price before the end is below 200, every later one above 900. */
const END = T0 + 60 * DAY + 5 * HOUR;
const path = (step: number) => (i: number): number => (T0 + (i + 1) * step > END ? 1000 : 100 + Math.sin(i / 7) * 5);
const source = (): DataProvider => {
    const served: Record<string, OHLCV[]> = { '60': candles(1600, path(HOUR), 1), '240': candles(400, path(4 * HOUR), 1, 4 * HOUR), D: candles(66, path(DAY), 1, DAY) };
    return {
        getBars: (_t, tf, { from = -Infinity, to = Infinity, limit = 1e9 }) => Promise.resolve((served[tf.toUpperCase()] ?? []).filter((b) => b.time >= from && b.time <= to).slice(-limit)),
        listSymbols: () => Promise.resolve([{ ticker: 'AAA', description: 'A' }]),
        subscribe: () => () => {},
    };
};

describe('a chart that ends in the past', () => {
    it('has no candle that closed later, on any timeframe, whatever range is asked for', async () => {
        const market = sealed(source(), END);
        expect(market.subscribe).toBeUndefined();
        for (const [tf, size] of [['60', HOUR], ['240', 4 * HOUR], ['D', DAY]] as const) {
            for (const range of [{}, { to: END + 9 * DAY }, { from: T0 }, { to: END - 1, limit: 30 }]) {
                const bars = await market.getBars('AAA', tf, range);
                expect(bars.length).toBeGreaterThan(20);
                expect(Math.max(...bars.map((b) => b.high)), tf).toBeLessThan(200);
                const last = bars[bars.length - 1]!;
                const real = last.volume === 0 ? bars[bars.length - 2]! : last;
                expect(real.time + size).toBeLessThanOrEqual(END);
                expect(real.time + 2 * size, 'and lacks none that did').toBeGreaterThan(END);
                if (last.volume === 0) expect([last.open, last.high, last.low, last.close]).toEqual(Array(4).fill(real.close));
            }
        }
    });

    it('a month is closed when its last day is over', async () => {
        const months: OHLCV[] = [9, 10].map((m) => ({ time: Date.UTC(2026, m, 1), open: 1, high: 2, low: 1, close: 2, volume: 5 }));
        const at = async (until: number): Promise<number> => (await sealed({ getBars: () => Promise.resolve(months) }, until).getBars('A', 'M', {})).filter((b) => b.volume).length;
        expect(await at(Date.UTC(2026, 9, 31, 12))).toBe(0); // 30 days are over, October is not
        expect(await at(Date.UTC(2026, 10, 1))).toBe(1);
    });

    it('replays at its end, where the tools count its last candle as closed and find nothing later', async () => {
        await chartOf(); // sizes the page
        const host = document.createElement('div');
        document.body.append(host);
        const ws = new VelaWorkspace(host, { layout: '1', symbol: 'AAA', timeframe: '60', live: false, volume: false, providers: { test: () => sealed(source(), END) } } as never);
        const chart = ws.cell('c1')!.chart as never as Parameters<typeof contextOf>[0];
        await chart.ready();
        await chart.historyComplete();
        await chart.replay.start({ from: END - HOUR });
        expect(chart.replay.state).toMatchObject({ active: true, cursorTime: END - HOUR, remaining: 1 });
        const ctx = contextOf(chart);
        for (const timeframe of ['240', 'D', '60']) {
            await ok(ctx, 'switch_market', { timeframe });
            expect(chart.replay.state.active, timeframe).toBe(true);
            const rows = JSON.stringify([await ok(ctx, 'get_candles', { count: 500 }), await ok(ctx, 'read_timeframes', { timeframes: ['60', '240', 'D'] })]);
            expect(rows).not.toMatch(/\b1000\b|\b99\d\b/);
        }
        const [last] = (await ok(ctx, 'get_candles', { count: 1 })).rows;
        expect(last[0], 'back where it was before the bigger timeframes').toBe(new Date(END - HOUR).toISOString().replace(':00.000Z', 'Z'));
        await ok(ctx, 'switch_market', { timeframe: 'D' });
        const { timeframes } = await ok(ctx, 'read_timeframes', { timeframes: ['60'] });
        expect(timeframes).toHaveLength(1);
        let kept: Call | undefined;
        const record = new TrackRecord({ chart: () => chart, store: { load: () => Promise.resolve([]), save: (c) => void (kept = c) } });
        record.add({ bias: 'bullish', confidence: 0.6, summary: '', invalidation: '', levels: [] }, 'x');
        expect(kept).toMatchObject({ at: END, replay: true });
        ws.destroy();
    });
});

describe('the comparison', () => {
    const plan = { tickers: ['A', 'B', 'C'], timeframe: '60', from: T0, everyHours: 29, count: 24 };
    const one: ReplayCase = { id: 'A', ticker: 'A', timeframe: '60', until: T0 + 100 * HOUR };
    /** 100 candles that rise by 1 each, one average candle being 2. */
    const before: OHLCV[] = Array.from({ length: 100 }, (_, i) => ({ time: T0 + i * HOUR, open: 100 + i, high: 101.5 + i, low: 99.5 + i, close: 101 + i, volume: 1 }));
    const after = (slope: number): OHLCV[] => Array.from({ length: 120 }, (_, i) => ({ time: one.until + i * HOUR, open: 200 + i * slope, high: 200.1 + Math.max(i * slope, (i + 1) * slope), low: 199.9 + Math.min(i * slope, (i + 1) * slope), close: 200 + (i + 1) * slope, volume: 1 }));
    const said = (over: object = {}) => ({ bias: 'bearish' as const, confidence: 0.6, summary: '', invalidation: '', levels: [], timeframe: '60', ...over });
    const short = { direction: 'short' as const, entry: 200, stop: 202, target: 190, reason: '' };

    it('spreads the cases over markets and hours of the day', () => {
        const cases = replayCases(plan);
        expect(new Set(cases.map((c) => c.id)).size).toBe(24);
        expect(new Set(cases.map((c) => new Date(c.until).getUTCHours())).size).toBe(24);
        expect(cases.filter((c) => c.ticker === 'A')).toHaveLength(8);
        expect(scoredSpan(one, '240').to - one.until).toBe(102 * 4 * HOUR);
    });

    it('judges the analyst and the rules by the same prices and costs', () => {
        const { calls } = judgeCase(one, said({ idea: short }), before, after(-0.5), '60', 0.001);
        expect(calls.analyst.result).toMatchObject({ direction: { state: 'right' }, idea: { state: 'target', r: expect.closeTo(5 - 0.1, 5) } });
        // Stop 1.5 and target 3 average candles of 2: a risk of 3, on which 0.1% of 200 is 0.067.
        expect(calls.side.result!.idea).toMatchObject({ state: 'target', r: expect.closeTo(2 - 0.0667, 2) });
        expect(calls.trend).toMatchObject({ bias: 'bullish', result: { direction: { state: 'wrong' }, idea: { state: 'stop', r: expect.closeTo(-1.0667, 2) } } });
        expect(calls.against.bias).toBe('bearish');
    });

    it('starts the clock where the chart ended, though the call was made on a slower chart', () => {
        const slow = { ...said({ idea: short, timeframe: '240' }), at: one.until - 3 * HOUR, price: 150, atr: 50 };
        const { calls } = judgeCase(one, slow, before, after(-0.5), '60', 0);
        expect(calls.analyst).toMatchObject({ at: one.until, price: 200, timeframe: '240', result: { direction: { state: 'right' }, idea: { r: 5 } } });
    });

    it('counts a call without a trade as nothing won, and says how far luck reaches', () => {
        const all = [judgeCase(one, said({ idea: short }), before, after(-0.5), '60', 0), judgeCase(one, said({ bias: 'neutral' }), before, after(-0.5), '60', 0)];
        const s = standings(all);
        expect(s.analyst).toMatchObject({ trades: 1, r: 5, perCase: 2.5, judged: 1, right: 1 });
        expect(s.side).toMatchObject({ trades: 1 });
        expect(s.trend).toMatchObject({ trades: 2, r: -2, lead: { mean: 3.5 } });
        expect(s.trend.lead!.low).toBeLessThan(0);
        expect(spread([1, 1, 1, 1])).toEqual({ mean: 1, low: 1, high: 1 });
        const { low, high } = spread(Array.from({ length: 40 }, (_, i) => (i % 2 ? 1 : -1)));
        expect([low, high]).toEqual([expect.closeTo(-0.324, 2), expect.closeTo(0.324, 2)]);
    });
});
