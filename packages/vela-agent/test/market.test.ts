// @vitest-environment jsdom
// Milestone 2.1: the market is measured by fixed rules, and read correctly.
import { describe, expect, it } from 'vitest';
import { adx, atrSeries, levels, regression, swings } from '../src/market/measure';
import { APPROACH, marketState, MIN_BARS } from '../src/market/state';
import { candles, downtrend, HOUR, range, T0, uptrend } from './harness';

const bar = (i: number, high: number, low: number, close = (high + low) / 2) => ({ time: T0 + i * HOUR, open: close, high, low, close, volume: 1 });

describe('measurements', () => {
    it('average true range counts the gap from the previous close', () => {
        const bars = [bar(0, 12, 10, 11), bar(1, 22, 20, 21), bar(2, 22, 20, 21)];
        expect(atrSeries(bars, 2)).toEqual([NaN, (2 + 11) / 2, ((2 + 11) / 2 + 2) / 2]);
    });

    it('ADX is high and one-sided in a straight climb, low in a back-and-forth', () => {
        const climb = adx(uptrend(150))!;
        expect(climb.plus).toBeGreaterThan(climb.minus);
        const steady = adx(candles(150, (i) => 100 + i, 0.2))!;
        expect(steady.adx).toBeGreaterThan(60);
        expect(adx(candles(150, (i) => 100 + (i % 2), 0.5))!.adx).toBeLessThan(20);
        expect(adx(uptrend(20))).toBeNull();
    });

    it('regression gives the rise and how straight it was', () => {
        expect(regression([1, 2, 3, 4])).toEqual({ rise: 3, r2: 1 });
        expect(regression([5, 5, 5])).toEqual({ rise: 0, r2: 0 });
    });

    it('swings alternate, sit on real extremes, and leave out the unconfirmed end', () => {
        const highs = [1, 2, 9, 2, 1, 2, 3, 2, 1, 8];
        const found = swings(highs.map((h, i) => bar(i, h, h - 1)), 2);
        expect(found).toEqual([
            { kind: 'high', time: T0 + 2 * HOUR, price: 9 },
            { kind: 'low', time: T0 + 4 * HOUR, price: 0 },
            { kind: 'high', time: T0 + 6 * HOUR, price: 3 },
        ]);
    });

    it('levels are found where the market turned, on the right side of the price', () => {
        const found = levels(range());
        const top = found.find((l) => l.role === 'resistance' && l.touches >= 4)!;
        const bottom = found.find((l) => l.role === 'support' && l.touches >= 4)!;
        expect(top.price).toBeGreaterThan(104);
        expect(top.price).toBeLessThan(107);
        expect(bottom.price).toBeGreaterThan(93);
        expect(bottom.price).toBeLessThan(96);
        expect([...found].sort((a, b) => a.distanceAtr - b.distanceAtr)).toEqual(found);
    });
});

describe('market state', () => {
    it.each([
        ['trend_up', uptrend()],
        ['trend_down', downtrend()],
        ['range', range()],
        // A climb that has turned around for its last 25 bars.
        ['transition', candles(200, (i) => 100 + (i < 178 ? i * 0.8 : 142.4 - (i - 178) * 1.0), 1)],
        // Quiet, then wild swings that lead nowhere.
        ['volatile', candles(300, (i) => 100 + (i < 260 ? Math.sin(i / 6) : Math.sin(i * 2) * 8), 1)],
    ] as const)('reads %s', (regime, bars) => {
        expect(marketState(bars)!.regime).toBe(regime);
        expect(APPROACH[regime].use).not.toBe('');
    });

    it('is the same whatever the price scale', () => {
        const scaled = uptrend().map((b) => ({ ...b, open: b.open * 1e-5, high: b.high * 1e-5, low: b.low * 1e-5, close: b.close * 1e-5 }));
        const [a, b] = [marketState(uptrend())!, marketState(scaled)!];
        expect(b.regime).toBe(a.regime);
        expect(b.moveAtr).toBeCloseTo(a.moveAtr, 6);
    });

    it('says nothing on too few candles, or on a price that never moved', () => {
        expect(marketState(uptrend(MIN_BARS - 1))).toBeNull();
        expect(marketState(Array.from({ length: 100 }, (_, i) => bar(i, 5, 5, 5)))).toBeNull();
    });
});
