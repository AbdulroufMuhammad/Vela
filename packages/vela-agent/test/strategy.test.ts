// @vitest-environment jsdom
// Milestones 6.1 and 6.2: strategies are tested on the past without hindsight, an edge that was
// planted is found, and one that is only luck is not called an edge.
import type { OHLCV } from '@luxalgo/vela';
import { describe, expect, it } from 'vitest';
import { anyMoment, backtest, judge, Past, pickedThen, standing, tally, verdict, type Strategy, type Trade } from '../src/strategy/backtest';
import { outlook } from '../src/strategy/outlook';
import { PRESETS } from '../src/strategy/presets';
import { RuleBook, RuleError } from '../src/strategy/rules';
import { chartOf, contextOf, HOUR, ok, refused, T0 } from './harness';

/** The same numbers on every run. */
function random(seed: number): () => number {
    let s = seed;
    return () => {
        s = (s + 0x6d2b79f5) | 0;
        let t = Math.imul(s ^ (s >>> 15), 1 | s);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

/** A market whose next step is chance plus whatever `push` adds, seeing the candles so far. */
function walk(n: number, seed: number, push: (bars: OHLCV[]) => number = () => 0): OHLCV[] {
    const next = random(seed);
    const bars: OHLCV[] = [];
    let price = 1000;
    for (let i = 0; i < n; i += 1) {
        const open = price;
        const drift = push(bars);
        let [high, low] = [open, open];
        for (let k = 0; k < 8; k += 1) {
            price += (next() + next() + next() - 1.5) * 1.6 + drift / 8;
            high = Math.max(high, price);
            low = Math.min(low, price);
        }
        bars.push({ time: T0 + i * HOUR, open, high, low, close: price, volume: 100 + next() * 50 });
    }
    return bars;
}
const bar = (i: number, open: number, high: number, low: number, close: number): OHLCV => ({ time: T0 + i * HOUR, open, high, low, close, volume: 1 });
const flat = (n: number, at = 100): OHLCV[] => Array.from({ length: n }, (_, i) => bar(i, at, at + 1, at - 1, at));

describe('the rule language', () => {
    const bars = walk(300, 1);
    const read = (text: string, on = bars) => new RuleBook(on).read(text).values;

    it('works out what it says', () => {
        const i = 200;
        const highs = bars.slice(i - 20, i).map((b) => b.high);
        expect(read('highest(20)[1]')[i]).toBe(Math.max(...highs));
        expect(read('sma(3)')[i]).toBeCloseTo((bars[i]!.close + bars[i - 1]!.close + bars[i - 2]!.close) / 3);
        expect(read('2 + 3 * 4 - 6 / 2')[i]).toBe(11);
        expect(read('-(high - low) * 2')[i]).toBeCloseTo((bars[i]!.low - bars[i]!.high) * 2);
        expect(read('close > open')[i]).toBe(bars[i]!.close > bars[i]!.open ? 1 : 0);
        expect(read('close > open and close <= open or 1 < 2')[i]).toBe(1);
        expect(read('hour')[i]).toBe(new Date(bars[i]!.time).getUTCHours());
        const up = read('crossed_above(close, sma(20))');
        const [c, m] = [read('close'), read('sma(20)')];
        up.forEach((v, k) => expect(v, String(k)).toBe(k > 19 && c[k]! > m[k]! && c[k - 1]! <= m[k - 1]! ? 1 : 0));
    });

    it('sees nothing that came later: every function gives the same with the future cut off', () => {
        const all = ['ema(20)', 'sma(20)', 'stdev(20)', 'rsi(14)', 'atr(14)', 'adx(14)', 'highest(20)', 'lowest(20)', 'volume_avg(20)', 'atr_rank(50)', 'swing_high(3)', 'swing_low(3)', 'close[5]', 'any(close > highest(20)[1], 5)', 'crossed_below(ema(5), ema(20))', 'max(close, sma(5)) - min(open, low) + abs(close - open)'];
        for (const text of all) {
            const whole = read(text);
            for (const cut of [120, 121, 200, 257]) expect(read(text, bars.slice(0, cut)), `${text} at ${cut}`).toEqual(whole.slice(0, cut));
        }
    });

    it('says what is wrong with a rule', () => {
        const wrong: Array<[string, RegExp]> = [['close >', /ends too early/], ['foo(3) > 1', /no "foo"/], ['close[-1]', /whole number from 0/], ['ema(0)', /from 1 to 500/], ['close close', /out of place/], ['close = 3', /not understood/], ['ema(20', /expected "\)"/], ['constructor', /no "constructor"/]];
        for (const [text, why] of wrong) {
            expect(() => read(text), text).toThrow(why);
            expect(() => read(text), text).toThrow(RuleError);
        }
    });
});

describe('a strategy on the past', () => {
    const jump: Strategy = { name: 'jump', direction: 'long', when: ['close > 104'], stop: 'close - 5', target_r: 2 };

    it('enters at the open after the signal, and ends at its target or stop, costs taken off', () => {
        const bars = flat(120);
        bars[60] = bar(60, 100, 106, 100, 105);
        bars[61] = bar(61, 106, 108, 105, 107); // entry 106, stop 100, target 118
        for (let i = 62; i < 70; i += 1) bars[i] = bar(i, 104, 104, 103, 103.5);
        bars[70] = bar(70, 104, 119, 104, 103);
        const past = new Past(bars);
        expect(backtest(jump, past, 0).trades).toMatchObject([{ signal: 60, exit: 70, r: 2 }]);
        expect(backtest(jump, past, 0.001).trades[0]!.r).toBeCloseTo(2 - 0.106 / 6);
        bars[65] = bar(65, 104, 119, 99, 104); // both in one candle: the stop
        expect(backtest(jump, new Past(bars), 0).trades).toMatchObject([{ exit: 65, r: -1 }]);
    });

    it('takes one trade at a time, and tells what is open at the last candle', () => {
        const bars = flat(120);
        for (let i = 60; i < 120; i += 1) bars[i] = bar(i, 105, 106, 104.5, 105.5);
        const past = new Past(bars);
        const { trades, open } = backtest({ ...jump, hold: 20 }, past, 0);
        // Entered at 61, out at the open of 81, and the close of 81 signals again.
        expect(trades.map((t) => [t.signal, t.exit])).toEqual([[60, 81], [81, 102]]);
        expect(open).toMatchObject({ state: 'in the trade', signal: 102 });
        const waits = backtest({ ...jump, when: ['close > 104', 'close[1] < 104'], entry: 'close - 3', wait: 5 }, past, 0);
        expect(waits).toMatchObject({ trades: [], neverEntered: 1, open: null });
        expect(backtest(jump, new Past(bars.slice(0, 61)), 0).open).toMatchObject({ state: 'enter at the next open', plan: { entry: 105.5 } });
    });

    it('decides nothing with hindsight: trades that had ended are the same with the future cut off', () => {
        const bars = walk(900, 5);
        const whole = new Past(bars);
        const cut = new Past(bars.slice(0, 600));
        for (const s of PRESETS) {
            const before = backtest(s, whole, 0.0005).trades.filter((t) => t.exit < 600);
            expect(backtest(s, cut, 0.0005).trades, `${s.name} ${s.direction}`).toEqual(before);
        }
    });

    it('runs every ready-made strategy, and long and short mirror each other', () => {
        const bars = walk(2500, 9);
        const turned = bars.map((b) => ({ ...b, open: 4000 - b.open, high: 4000 - b.low, low: 4000 - b.high, close: 4000 - b.close }));
        const [a, b] = [new Past(bars), new Past(turned)];
        for (const s of PRESETS.filter((p) => p.direction === 'long')) {
            const short = PRESETS.find((p) => p.name === s.name && p.direction === 'short')!;
            const [x, y] = [backtest(s, a, 0).trades, backtest(short, b, 0).trades];
            expect(x.length, s.name).toBeGreaterThan(3);
            expect(y.map((t) => t.signal), s.name).toEqual(x.map((t) => t.signal));
            y.forEach((t, k) => expect(t.r).toBeCloseTo(x[k]!.r, 6));
        }
    });

    it('says which conditions are missing now, with their values', () => {
        const past = new Past(flat(120));
        expect(standing({ ...jump, when: ['close > 104', 'high > low'] }, past)).toEqual([
            { condition: 'close > 104', holds: false, now: [100, 104] },
            { condition: 'high > low', holds: true, now: [101, 99] },
        ]);
    });
});

describe('what a result is worth', () => {
    const judge = (bars: OHLCV[]) => {
        const past = new Past(bars);
        return PRESETS.map((s) => {
            const { trades } = backtest(s, past, 0.0005);
            return { name: `${s.name} ${s.direction}`, v: verdict(trades, () => anyMoment(trades, s.direction, past, 0.0005), PRESETS.length), r: tally(trades).mean };
        });
    };

    it('finds an edge that is there: breakouts that keep going', () => {
        // After a close above the last 20 highs, the next candles are pushed up.
        const bars = walk(3000, 3, (b) => {
            for (let back = 1; back <= 10; back += 1) {
                const i = b.length - back;
                if (i > 20 && b[i]!.close > Math.max(...b.slice(i - 20, i).map((x) => x.high))) return 1.6;
            }
            return -0.35;
        });
        const found = judge(bars);
        expect(found.find((f) => f.name === 'breakout long')).toMatchObject({ v: 'strong' });
        expect(found.find((f) => f.name === 'breakout short')!.v).not.toBe('strong');
    });

    it('calls almost nothing strong where there is only chance', () => {
        const all = Array.from({ length: 12 }, (_, k) => judge(walk(1500, 100 + k))).flat();
        expect(all.filter((f) => f.v === 'strong').length / all.length).toBeLessThan(0.02);
        expect(all.filter((f) => f.v === 'some support').length / all.length).toBeLessThan(0.2);
    });
});

describe('the picking, tested on what came after each pick', () => {
    it('picks by what had ended by then, and by nothing later', () => {
        const bars = walk(1600, 11, (b) => Math.sin(b.length / 60) * 1.2);
        const [whole, cut] = [new Past(bars), new Past(bars.slice(0, 1200))];
        const early = pickedThen(PRESETS, whole, 0.0005).filter((t) => t.exit < 1200);
        expect(early.length).toBeGreaterThan(10);
        expect(pickedThen(PRESETS, cut, 0.0005)).toEqual(early);
    });

    it('does not carry a result from other kinds of market into one where it lost', () => {
        const past = new Past(walk(1200, 4));
        const here = past.regime(1199);
        const s = PRESETS[0]!;
        const trades = (n: number, regime: Trade['regime'], r: number): Trade[] => Array.from({ length: n }, (_, i) => ({ signal: i * 9, exit: i * 9 + 5, regime, r: r + (i % 2 ? 0.2 : -0.2), risk: 2, reward: 4 }));
        const other = here === 'range' ? 'trend_up' : 'range';
        const good = trades(40, other, 1.5);
        expect(judge(s, good, past, 0, 16)).toMatchObject({ verdict: 'some support', inKind: false });
        expect(judge(s, [...good, ...trades(3, here, -1)], past, 0, 16)).toMatchObject({ verdict: 'no edge', inKind: false });
        expect(judge(s, [...good, ...trades(40, here, -1)], past, 0, 16)).toMatchObject({ verdict: 'loses', inKind: true });
    });
});

describe('what followed moments like this one', () => {
    it('finds what similar moments did, and says how far price went', () => {
        // Price is pulled back to 1000: stretched up, it falls.
        const bars = walk(3000, 21, (b) => (1000 - (b[b.length - 1]?.close ?? 1000)) * 0.06);
        const far = [...bars.keys()].filter((i) => i > 2000);
        const top = far.reduce((a, i) => (bars[i]!.close > bars[a]!.close ? i : a));
        const out = outlook(new Past(bars.slice(0, top + 1)), 24, [2, -2, 0])!;
        expect(out.similar!.down).toBeGreaterThan(out.any.down + 0.15);
        expect(out.similar!.touched[1]).toBeGreaterThan(out.similar!.touched[0]!);
        expect(out.similar!.touched[2]).toBeGreaterThan(0.9);
        expect([...out.similar!.end]).toEqual([...out.similar!.end].sort((a, b) => a - b));
    });
});

describe('the tools the model calls', () => {
    const bars = walk(1500, 3, (b) => {
        for (let back = 1; back <= 10; back += 1) {
            const i = b.length - back;
            if (i > 20 && b[i]!.close > Math.max(...b.slice(i - 20, i).map((x) => x.high))) return 1.6;
        }
        return -0.35;
    });

    it('names what fits, what it waits for, and whether picking this way paid', async () => {
        const ctx = contextOf(await chartOf({ 'AAA 60': bars }));
        const out = await ok(ctx, 'find_strategies');
        expect(out.candles).toBe(1499); // without the one that is still forming
        expect(out.fitting.map((f: any) => `${f.name} ${f.direction}`)).toContain('breakout long');
        const breakout = out.fitting.find((f: any) => f.name === 'breakout' && f.direction === 'long');
        expect(breakout.now.state === 'no signal' ? breakout.now.missing[0] : breakout.now.entry).toBeTruthy();
        expect(out.fitting.length + out.others.length).toBe(16);
        expect(out.picks_checked.means).toMatch(/kept working|a little better/);
    });

    it('tests a strategy the model wrote, counts the tries, and explains a bad rule', async () => {
        const ctx = contextOf(await chartOf({ 'BBB 60': bars }));
        const own = { name: 'fast breakout', direction: 'long', when: ['close > highest(10)[1]'], stop: 'close - 1.5 * atr(14)', target_r: 2 };
        const one = await ok(ctx, 'test_strategy', own);
        expect(one.in_all.trades).toBeGreaterThan(20);
        expect(one.strategies_tried_here).toBe(1);
        expect((await ok(ctx, 'test_strategy', own)).strategies_tried_here).toBe(1);
        expect((await ok(ctx, 'test_strategy', { ...own, when: ['close > highest(12)[1]'] })).strategies_tried_here).toBe(2);
        expect(await refused(ctx, 'test_strategy', { ...own, when: ['close > future(3)'] })).toContain('there is no "future"');
        expect(await refused(ctx, 'test_strategy', { ...own, target: 'sma(20)' })).toContain('either target');
        expect((await ok(ctx, 'test_strategy', { ...own, stop: 'close + 5' })).in_all.trades).toBe(0);
    });

    it('sees nothing after a replay, and refuses too little history', async () => {
        const chart = await chartOf({ 'CCC 60': bars, 'CCC D': bars.slice(0, 100) });
        const ctx = contextOf(chart);
        await chart.replay.start({ from: bars[899]!.time });
        const shown = chart.bars().length;
        expect(shown).toBeLessThan(1000);
        const out = await ok(ctx, 'find_strategies');
        expect(out.candles).toBe(shown);
        const look = await ok(ctx, 'market_outlook', { candles: 12, prices: [bars[shown - 1]!.close] });
        expect(look.price).toBeCloseTo(bars[shown - 1]!.close, 4);
        expect(Object.values(look.any_moment.touched)).toEqual([expect.stringMatching(/^(9\d|100)%$/)]);
        expect(await refused(ctx, 'find_strategies', { timeframe: 'D' })).toContain('at least 300');
    });
});
