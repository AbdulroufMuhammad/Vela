// @vitest-environment jsdom
// Milestone 3.1: each analysis tool finds a planted case, stays quiet without one, and never sees past a replay.
import { describe, expect, it } from 'vitest';
import type { OHLCV } from '@luxalgo/vela';
import { confluence } from '../src/market/confluence';
import { ladder } from '../src/market/data';
import { baseRate } from '../src/market/idea';
import { openGaps, orderBlocks, periodLevels, pools, sweeps } from '../src/market/liquidity';
import { atrSeries } from '../src/market/measure';
import { divergences, rsi } from '../src/market/momentum';
import { plans, worth } from '../src/market/plan';
import { candlePatterns, chartPatterns } from '../src/market/patterns';
import { volumeProfile } from '../src/market/profile';
import { stopPlaces } from '../src/market/stops';
import { structure } from '../src/market/structure';
import { isoTime } from '../src/tools/format';
import { call, candles, chartOf, contextOf, HOUR, noise, ok, refused, T0, uptrend } from './harness';

const DAY = 24 * HOUR;
/** Candles through the given turning points, `per` bars apart, with small even wicks. */
function through(prices: readonly number[], per = 8, wick = 0.3): OHLCV[] {
    const out: OHLCV[] = [];
    let prev = prices[0]!;
    for (let i = 1; i < prices.length; i += 1) {
        for (let k = 1; k <= per; k += 1) {
            const close = prices[i - 1]! + ((prices[i]! - prices[i - 1]!) * k) / per;
            out.push({ time: T0 + out.length * HOUR, open: prev, high: Math.max(prev, close) + wick, low: Math.min(prev, close) - wick, close, volume: 100 });
            prev = close;
        }
    }
    return out;
}
const flat = (n: number, price = 100): OHLCV[] => Array.from({ length: n }, (_, i) => ({ time: T0 + i * HOUR, open: price, high: price + 1, low: price - 1, close: price + (i % 2 ? 0.5 : -0.5), volume: 100 }));
const at = (bars: OHLCV[], i: number, o: number, h: number, l: number, c: number): void => void (bars[i] = { ...bars[i]!, open: o, high: h, low: l, close: c });

describe('structure', () => {
    it('labels the swings, sees each break, and names what turns the trend', () => {
        const s = structure(through([100, 110, 105, 118, 112, 126, 121]));
        expect(s.trend).toBe('up');
        expect(s.swings.map((w) => w.label)).toEqual([null, null, 'HH', 'HL', 'HH']);
        expect(s.events.map((e) => [e.kind, e.direction, Math.round(e.level)])).toEqual([['break', 'up', 110], ['break', 'up', 118]]);
        expect(s.invalidation).toMatchObject({ kind: 'low', price: expect.closeTo(111.7, 1) });
    });

    it('calls the first close against the trend\'s base a change, and a minor low no change', () => {
        const s = structure(through([100, 110, 105, 118, 112, 126, 108, 113, 101]));
        expect(s.events.map((e) => [e.kind, e.direction])).toEqual([['break', 'up'], ['break', 'up'], ['change', 'down'], ['break', 'down']]);
        expect(s.trend).toBe('down');
        const dip = structure(through([100, 110, 105, 118, 112, 126, 123, 125, 121.5, 124]));
        expect(dip.trend).toBe('up');
    });

    it('uses no bar before it was there: an event does not depend on what came later', () => {
        const bars = candles(260, (i) => 100 + Math.sin(i / 9) * 6 + Math.sin(i / 31) * 9, 1.5);
        const all = structure(bars).events;
        expect(all.length).toBeGreaterThan(5);
        for (const cut of [90, 150, 210]) expect(structure(bars.slice(0, cut)).events).toEqual(all.filter((e) => e.time <= bars[cut - 1]!.time));
    });
});

describe('liquidity', () => {
    it('finds an open gap, cuts off what was traded back into, and drops a filled one', () => {
        const bars = flat(60);
        for (let i = 40; i < 60; i += 1) at(bars, i, 110, 111, 109, 110);
        at(bars, 39, 100, 110.5, 100, 110);
        expect(openGaps(bars)).toMatchObject([{ side: 'bullish', bottom: 101, top: 109, time: bars[39]!.time }]);
        at(bars, 50, 110, 111, 104, 110);
        expect(openGaps(bars)).toMatchObject([{ bottom: 101, top: 104, whole: { bottom: 101, top: 109 } }]);
        at(bars, 52, 110, 111, 100, 110);
        expect(openGaps(bars)).toEqual([]);
    });

    it('finds the last candle before a run, until a close goes through it', () => {
        const bars = flat(60);
        at(bars, 40, 100.5, 101, 99, 99.5);
        [103, 106, 109].forEach((c, k) => at(bars, 41 + k, c - 3, c + 0.5, c - 3.5, c));
        for (let i = 44; i < 60; i += 1) at(bars, i, 109, 110, 108, 109.2);
        expect(orderBlocks(bars)).toContainEqual({ side: 'bullish', top: 101, bottom: 99, time: bars[40]!.time });
        at(bars, 55, 109, 109, 97, 98);
        expect(orderBlocks(bars).filter((b) => b.time === bars[40]!.time)).toEqual([]);
    });

    it('finds equal highs while they stand, then the bar that swept them', () => {
        const bars = through([100, 110, 104, 110.02, 103, 107]);
        expect(pools(bars).filter((p) => p.side === 'above')).toMatchObject([{ price: expect.closeTo(110.32, 2), times: [expect.any(Number), expect.any(Number)] }]);
        expect(sweeps(bars).filter((s) => s.side === 'above' && s.level > 110.31)).toEqual([]);
        const after = [...bars, { time: T0 + bars.length * HOUR, open: 107, high: 112, low: 106, close: 107, volume: 1 }];
        expect(pools(after).filter((p) => p.side === 'above')).toEqual([]);
        expect(sweeps(after).pop()).toMatchObject({ side: 'above', extreme: 112, time: T0 + bars.length * HOUR });
    });

    it('takes the previous UTC day and Monday week, and leaves out a period it saw only part of', () => {
        const bars = candles(24 * 10, (i) => 100 + i * 0.1, 0); // from Monday 5 January
        const levels = Object.fromEntries(periodLevels(bars).map((l) => [l.name, l.price]));
        const day = bars.slice(24 * 8, 24 * 9);
        expect(levels['previous day high']).toBe(Math.max(...day.map((b) => b.high)));
        expect(levels['day open']).toBe(bars[24 * 9]!.open);
        expect(levels['previous week low']).toBe(bars[0]!.low);
        expect(levels['week open']).toBe(bars[24 * 7]!.open);
        expect(periodLevels(bars.slice(5)).map((l) => l.name)).not.toContain('previous week low');
        expect(periodLevels(candles(50, () => 100, 1, DAY)).map((l) => l.name)).not.toContain('previous day high');
    });
});

describe('momentum and volume', () => {
    it('RSI matches the chart\'s own', async () => {
        const chart = await chartOf();
        const own = chart.addNativeIndicator('rsi');
        await new Promise((r) => setTimeout(r, 60));
        const points = own.series()[0]!.points;
        expect(rsi(chart.bars()).pop()!).toBeCloseTo(points[points.length - 1]!.value!, 6);
    });

    it('sees a higher high on weaker momentum as a bearish divergence', () => {
        // A steep climb, then a slow crawl to a higher high.
        const bars = [...through([100, 99, 101, 99, 120, 114], 6), ...through([114, 116, 115, 118, 117, 122, 116], 5)].map((b, i) => ({ ...b, time: T0 + i * HOUR }));
        expect(divergences(bars)[0]).toMatchObject({ kind: 'regular', side: 'bearish', from: { price: expect.closeTo(120.3, 1) }, to: { price: expect.closeTo(122.3, 1) } });
        expect(divergences(through([100, 110, 105, 118, 112, 130, 125])).filter((d) => d.kind === 'regular')).toEqual([]);
    });

    it('puts the point of control where the volume was', () => {
        const bars = candles(200, (i) => 100 + Math.sin(i / 8) * 10, 0.5).map((b) => ({ ...b, volume: Math.abs(b.close - 105) < 1 ? 1000 : 10 }));
        const p = volumeProfile(bars)!;
        expect(Math.abs(p.poc - 105)).toBeLessThan(1.2);
        expect(p.valueHigh - p.valueLow).toBeLessThan(6);
        expect(volumeProfile(bars.map((b) => ({ ...b, volume: 0 })))).toBeNull();
    });
});

describe('patterns', () => {
    const names = (b: OHLCV[]) => chartPatterns(b).map((p) => `${p.name} ${p.status}`);
    it.each([
        ['double top forming', [90, 88, 110, 103, 110.1, 105]],
        ['double top confirmed', [90, 88, 110, 103, 110.1, 101]],
        ['double bottom confirmed', [110, 112, 90, 97, 89.9, 99]],
        ['head and shoulders confirmed', [85, 84, 105, 98, 112, 98.3, 105.4, 96]],
        ['inverse head and shoulders forming', [115, 116, 95, 102, 88, 101.7, 94.8, 99]],
        ['ascending triangle forming', [90, 88, 110, 94, 110, 99, 110, 104, 107]],
        ['symmetrical triangle forming', [90, 88, 112, 92, 109, 95, 106, 98, 101]],
        ['rising wedge forming', [92, 90, 104, 97, 108, 103, 112, 109.5, 114.5]],
        ['falling channel forming', [112, 114, 104, 110, 100, 106, 96, 102, 97]],
        ['horizontal range forming', [104, 100, 110, 100.2, 110.1, 99.9, 109.9, 100.1, 105]],
    ])('recognizes a %s', (name, path) => {
        expect(names(through(path))).toContain(name);
    });

    it('gives the neckline and the target, and forgets a pattern that failed or got there', () => {
        const [p] = chartPatterns(through([90, 88, 110, 103, 110.1, 101]));
        expect(p).toMatchObject({ side: 'bearish', trigger: { down: expect.closeTo(102.7, 1) }, target: expect.closeTo(95, 0) });
        expect(names(through([90, 88, 110, 103, 110.1, 93])).join()).not.toContain('double top');
        expect(names(through([90, 88, 110, 103, 110.1, 105, 116])).join()).not.toContain('double top');
    });

    it('sees a plain trend as no reversal', () => {
        expect(names(through([100, 110, 105, 118, 112, 126, 121])).join()).not.toMatch(/top|bottom|shoulders|triangle/);
    });

    it('is rare on random walks', () => {
        let found = 0;
        for (let seed = 1; seed <= 60; seed += 1) {
            const rnd = noise(seed * 977);
            let p = 1000;
            found += chartPatterns(candles(200, () => (p += rnd() * 6), 2, HOUR, seed)).filter((x) => /top|bottom|shoulders/.test(x.name)).length;
        }
        expect(found).toBeLessThan(18);
    });

    it('reads candles by their shape', () => {
        const bars = flat(40);
        at(bars, 37, 100, 100.2, 95, 99.8);
        at(bars, 38, 99.6, 100, 98.5, 99);
        at(bars, 39, 98.8, 103, 98.5, 102.8);
        expect(candlePatterns(bars, 3).map((c) => [c.name, c.side])).toEqual([
            ['rejection of lower prices (long lower wick)', 'bullish'],
            ['inside bar', 'neutral'],
            ['engulfing', 'bullish'],
            ['strong full-body candle', 'bullish'],
        ]);
        expect(candlePatterns(flat(40), 3)).toEqual([]);
    });
});

describe('weighing', () => {
    it('ranks a price by the independent reasons that meet there', () => {
        const zones = confluence([{ name: 'a', price: 100, weight: 1 }, { name: 'b', price: 100.4, weight: 2 }, { name: 'c', price: 100.6, weight: 1 }, { name: 'd', price: 110, weight: 1 }, { name: 'e', price: 110.1, weight: 1 }, { name: 'f', price: 130, weight: 9 }], 1);
        expect(zones).toEqual([{ low: 100, high: 100.6, score: 4, reasons: ['a', 'b', 'c'] }, { low: 110, high: 110.1, score: 2, reasons: ['d', 'e'] }]);
    });

    it('base rates: a climb pays longs, a coin toss pays what the distances say', () => {
        expect(baseRate(uptrend(300), { long: true, stop: 5, target: 5, horizon: 100 }).hit).toBeGreaterThan(0.85);
        const rnd = noise(5);
        let p = 5000;
        const walk = candles(4000, () => (p += rnd() * 4), 0.5);
        const { hit, cases } = baseRate(walk, { long: true, stop: 5, target: 10, horizon: 500 });
        expect(cases).toBeGreaterThan(3000);
        expect(hit).toBeGreaterThan(0.2);
        expect(hit).toBeLessThan(0.45);
    });
});

describe('the tools', () => {
    const served = () => ({
        'AAA 60': candles(400, (i) => 100 + i * 0.1 + Math.sin(i / 9) * 5, 1),
        'AAA 240': candles(100, (i) => 100 + i * 0.4 + Math.sin(i / 2.25) * 5, 1, 4 * HOUR),
        'AAA D': candles(60, (i) => 60 + i, 1, DAY),
        'AAA 15': candles(400, (i) => 130 + Math.sin(i / 20) * 3, 0.5, HOUR / 4),
    });
    const STUDY = ['read_timeframes', 'measure_market', 'market_structure', 'find_swings', 'find_levels', 'find_liquidity', 'volume_profile', 'find_divergences', 'find_patterns', 'find_confluence'];

    it('read other timeframes without moving the chart', async () => {
        const ctx = contextOf(await chartOf(served()));
        expect(ladder('60')).toEqual(['D', '240', '60', '15']);
        const { timeframes } = await ok(ctx, 'read_timeframes');
        expect(timeframes.map((t: { timeframe: string; error?: string }) => [t.timeframe, t.error])).toEqual([['D', undefined], ['240', undefined], ['60', undefined], ['15', undefined]]);
        expect(timeframes[0]).toMatchObject({ regime: 'trend_up', averages: { price: 'above both' } });
        for (const name of STUDY.slice(1)) await ok(ctx, name, { timeframe: '240' });
        expect(ctx.chart.market.timeframe).toBe('60');
        expect(await refused(ctx, 'market_structure', { timeframe: '5' })).toContain('Only 0 candles');
        expect(await refused(ctx, 'market_structure', { timeframe: 'hourly' })).toContain('not a timeframe');
    });

    it('show nothing a replay hides, on any timeframe', async () => {
        const chart = await chartOf(served());
        const ctx = contextOf(chart);
        const cursor = T0 + 250 * HOUR;
        await chart.replay.start({ from: cursor });
        for (const timeframe of [undefined, '240', '15']) {
            for (const name of STUDY) {
                const out = await call(ctx, name, name === 'read_timeframes' ? {} : timeframe ? { timeframe } : {});
                const times = (JSON.stringify(out).match(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}Z/g) ?? []).map((t) => Date.parse(t));
                expect(Math.max(0, ...times), `${name} ${timeframe}`).toBeLessThan(cursor + HOUR);
            }
        }
        // 4-hour bars: the one that opens at bar 248 closes after the cursor's bar does, at 251.
        const swing = await ok(ctx, 'volume_profile', { timeframe: '240', count: 40 });
        expect(swing.from).toBe(isoTime(T0 + (62 - 40) * 4 * HOUR));
    });

    it('test_idea warns about a stop inside the noise and refuses one on the wrong side', async () => {
        const ctx = contextOf(await chartOf(served()));
        const last = ctx.chart.bars({ limit: 1 })[0]!.close;
        const tight = await ok(ctx, 'test_idea', { direction: 'long', entry: last, stop: last - 0.2, target: last + 0.2 });
        expect(tight.warnings.join()).toContain('noise');
        expect(tight).toMatchObject({ reward_to_risk: 1, win_rate_needed: 0.5 });
        expect(await refused(ctx, 'test_idea', { direction: 'short', entry: last, stop: last - 1, target: last - 2 })).toContain('stop above');
    });

    it('finds the places for a stop: past each turning point on the losing side, nearest first', () => {
        const bars = through([100, 104, 101, 108, 103, 112, 98, 99.5]);
        const at = (long: boolean, entry: number): number[] => stopPlaces([{ timeframe: '60', bars }], long, entry, 4).map((p) => p.behind.price);
        // Highs at 104.3, 108.3 and 112.3; a short at 100 may stop past each within 3 average candles.
        expect(at(false, 100)).toEqual([expect.closeTo(104.3, 1), expect.closeTo(108.3, 1)]);
        expect(at(false, 103)).toEqual([expect.closeTo(108.3, 1), expect.closeTo(112.3, 1)]); // 104.3 is inside the noise
        const [near] = stopPlaces([{ timeframe: '60', bars }], false, 100, 4);
        expect(near!.stop).toBeCloseTo(near!.behind.price + 0.6);
        expect(at(true, 105)).toEqual([expect.closeTo(102.7, 1), expect.closeTo(100.7, 1), expect.closeTo(97.7, 1)]);
        expect(at(true, 90)).toEqual([]);
    });

    it('test_idea calls out a wide stop when a nearer one is protected too, and prices both', async () => {
        const bars = through([100, 110, 104, 112, 103, 113, 101, 108, 102, 107, 100, 106, 99, 104, 100, 104, 100, 103], 8, 1);
        const ctx = contextOf(await chartOf({ 'AAA 60': bars }));
        const wide = await ok(ctx, 'test_idea', { direction: 'short', entry: 103, stop: 113.5, target: 88 });
        expect(wide.warnings.join()).toContain('nearer ones');
        expect(wide.this_stop.away).toBe('10.2%');
        const [near] = wide.other_stops;
        expect(near.stop).toBeLessThan(113.5);
        expect(near.behind).toMatch(/^the high of 2026-.* at 10\d.*, 60$/);
        expect(near.reward_to_risk).toBeGreaterThan(wide.this_stop.reward_to_risk);
        const fixed = await ok(ctx, 'test_idea', { direction: 'short', entry: 103, stop: near.stop, target: 88 });
        expect(fixed.warnings.join()).not.toContain('nearer ones');
    });

    it('plans: turning points behind every price, the highest reward first, what clearly did worse last', () => {
        const bars = candles(900, (i) => 100 + Math.sin(i / 7) * 5 + Math.sin(i / 40) * 9, 1.2);
        const price = bars[bars.length - 1]!.close;
        for (const direction of ['long', 'short'] as const) {
            const s = direction === 'long' ? 1 : -1;
            const found = plans(bars, { direction, entry: price, cost: 0.001, timeframe: '60' });
            expect(found.length, direction).toBeGreaterThan(1);
            const top = found.reduce((a, c) => (c.average > a.average ? c : a));
            const good = found.filter((c) => c.average >= top.average - top.error);
            expect(found.slice(0, good.length)).toEqual(good);
            expect(good.map((c) => c.rewardToRisk)).toEqual(good.map((c) => c.rewardToRisk).sort((a, b) => b - a));
            for (const c of found) {
                expect(c.rewardToRisk).toBeGreaterThanOrEqual(1.5);
                expect((c.entry - c.stop) * s).toBeGreaterThan(0);
                expect((c.behind.price - c.stop) * s).toBeGreaterThan(0);
                expect((price - c.entry) * s).toBeGreaterThanOrEqual(0); // never a worse entry than asked for
            }
        }
    });

    it('what a plan was worth counts wins, losses, costs and entries that never came', () => {
        // One steady climb: a long at the market always wins, a short always loses, a dip never comes.
        const bars = candles(400, (i) => 100 + i, 0.01);
        const [atr, price] = [atrSeries(bars), bars[399]!.close];
        const of = (direction: 'long' | 'short', entry: number, stop: number, target: number, cost = 0) => worth({ direction, entry, stop, target }, price, bars, atr, cost);
        expect(of('long', price, price - 2, price + 4)).toMatchObject({ won: 1, filled: 1, average: expect.closeTo(2, 1) });
        expect(of('short', price, price + 2, price - 4)).toMatchObject({ won: 0, average: expect.closeTo(-1, 1) });
        expect(of('long', price - 5, price - 7, price + 5)).toMatchObject({ filled: 0, trades: 0 });
        expect(of('long', price, price - 2, price + 4, 0.01).average).toBeLessThan(1.5);
    });

    it('plan_trade gives the numbers to draw with their past, and refuses an entry off the chart', async () => {
        const ctx = contextOf(await chartOf({ 'AAA 60': candles(900, (i) => 100 + Math.sin(i / 7) * 5 + Math.sin(i / 40) * 9, 1.2) }));
        const last = ctx.chart.bars({ limit: 1 })[0]!.close;
        const { plans: list } = await ok(ctx, 'plan_trade', { direction: 'long', entry: last });
        expect(list.length).toBeGreaterThan(0);
        expect(list[0]).toMatchObject({ stop_away: expect.stringMatching(/%$/), stop_behind: expect.stringContaining('2026-'), same_distances_in_the_past: { trades: expect.any(Number) } });
        expect(await refused(ctx, 'plan_trade', { direction: 'long', entry: last * 3 })).toContain('more than 10');
    });

    it('draw says when the result is hard to read', async () => {
        const chart = await chartOf();
        chart.setVisibleRange({ from: T0 + 50 * HOUR, to: T0 + 199 * HOUR });
        const ctx = contextOf(chart);
        const line = (price: number) => ({ type: 'hline', points: [{ price }], reason: 'x' });
        const p = (i: number, price: number) => ({ time: isoTime(T0 + i * HOUR), price });
        expect(await ok(ctx, 'draw', { drawings: [line(150), line(170)] })).not.toHaveProperty('hard_to_read');
        const out = await ok(ctx, 'draw', { drawings: [line(150.5), { type: 'fibretracement', points: [p(190, 170), p(194, 175)], reason: 'x' }] });
        expect(out.hard_to_read).toEqual([expect.stringContaining('one zone'), expect.stringContaining('Fibonacci')]);
    });
});
