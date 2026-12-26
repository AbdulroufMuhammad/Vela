// @vitest-environment jsdom
// Milestones 5.1 to 5.3: calls are kept, scored by fixed rules, shown, and read by the analyst.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { OHLCV, Vela } from '@luxalgo/vela';
import { ChartControl, stats, TrackRecord, type Call } from '../src';
import { recordView } from '../src/panel/record';
import { likely, score, scoringTimeframe } from '../src/record';
import type { Conclusion } from '../src/tools';
import { candles, chartOf, HOUR, T0 } from './harness';

const MIN5 = 300_000;
const NOTHING = { confidence: 0.6, summary: 'S.', invalidation: 'W.', levels: [] };
const long = { direction: 'long', entry: 98, stop: 96, target: 104, reason: 'R.' } as const;

/** Made at 100 on an hourly chart whose average candle is 1: a direction settles 2 away. */
const callOf = (over: Partial<Call> = {}): Call => ({ ...NOTHING, id: 'a', at: T0, symbol: 'test:AAA', timeframe: '60', bar: T0 - HOUR, price: 100, atr: 1, by: 'Opus', bias: 'bullish', ...over });
/** Five-minute candles after the call: `[open, high, low, close]`, or one price for a still one. */
const after = (...rows: Array<number | [number, number, number, number]>): OHLCV[] =>
    rows.map((r, i) => {
        const [open, high, low, close] = typeof r === 'number' ? [r, r, r, r] : r;
        return { time: T0 + i * MIN5, open, high, low, close, volume: 1 };
    });
const scored = (over: Partial<Call>, ...rows: Parameters<typeof after>) => score(callOf(over), after(...rows), '5');
const still = (n: number, price = 100): number[] => new Array<number>(n).fill(price);

describe('the direction', () => {
    it('is right two average candles its way, wrong two against it, and open until then', () => {
        expect(scored({}, 100, 101.9, 98.1).direction).toEqual({ state: 'open' });
        expect(scored({}, 100, [100, 102, 100, 101], 90).direction).toEqual({ state: 'right', at: T0 + 2 * MIN5 });
        expect(scored({}, 100, [100, 100, 98, 99], 110).direction).toEqual({ state: 'wrong', at: T0 + 2 * MIN5 });
        expect(scored({ bias: 'bearish' }, [100, 100, 98, 99]).direction).toMatchObject({ state: 'right' });
        expect(scored({ bias: 'bearish' }, [100, 102, 100, 101]).direction).toMatchObject({ state: 'wrong' });
        expect(scored({ bias: 'neutral' }, 100, 120)).toEqual({});
    });

    it('is wrong when one candle went both ways, unless it opened past the line', () => {
        expect(scored({}, [100, 103, 97, 100]).direction).toMatchObject({ state: 'wrong' });
        expect(scored({}, [103, 103, 97, 97]).direction).toMatchObject({ state: 'right' });
    });

    it('goes nowhere after 50 candles of its own timeframe, and candles before the call do not count', () => {
        expect(scored({}, ...still(50 * 12)).direction).toEqual({ state: 'open' });
        expect(scored({}, ...still(50 * 12), 120).direction).toEqual({ state: 'flat', at: T0 + 50 * HOUR });
        expect(score(callOf(), [{ time: T0 - MIN5, open: 100, high: 150, low: 50, close: 100 }], '5').direction).toEqual({ state: 'open' });
    });

    it('counts only the candles a market trades: a closed night does not use them up', () => {
        const days = Array.from({ length: 50 }, (_, d) => ({ time: T0 + d * 24 * HOUR, open: 100, high: 100, low: 100, close: 100 }));
        expect(score(callOf(), days, '60').direction).toEqual({ state: 'open' });
    });
});

describe('a trade idea', () => {
    const run = (...rows: Parameters<typeof after>) => scored({ idea: long }, ...rows).idea;

    it('waits for its entry, and then ends at the target or at the stop', () => {
        expect(run(100, 99)).toEqual({ state: 'waiting' });
        expect(run(100, [99, 99, 97.5, 98.5])).toEqual({ state: 'running' });
        expect(run(100, [99, 99, 97.5, 98.5], [99, 104, 99, 103])).toEqual({ state: 'target', at: T0 + 3 * MIN5, r: 3 });
        expect(run(100, [99, 99, 97.5, 98.5], [98, 98, 95, 95])).toEqual({ state: 'stop', at: T0 + 3 * MIN5, r: -1 });
        const short = { direction: 'short', entry: 102, stop: 104, target: 97, reason: 'R.' } as const;
        expect(scored({ bias: 'bearish', idea: short }, [100, 102, 100, 101], [101, 101, 97, 97]).idea).toMatchObject({ state: 'target', r: 2.5 });
    });

    it('is missed when the market leaves without it', () => {
        expect(run(100, [100, 104, 100, 104], 98)).toMatchObject({ state: 'missed' });
        expect(run(...still(50 * 12 + 1))).toMatchObject({ state: 'missed' });
        // A breakout entry whose stop is reached first.
        expect(scored({ idea: { ...long, entry: 102, stop: 99 } }, [100, 100, 98.9, 99], [100, 103, 100, 103]).idea).toMatchObject({ state: 'missed' });
    });

    it('loses whenever the order within a candle is unknown', () => {
        expect(run([99, 99, 95, 98])).toMatchObject({ state: 'stop', r: -1 }); // entry and stop
        expect(run(98, [99, 105, 95, 100])).toMatchObject({ state: 'stop' }); // stop and target
        expect(run([99, 105, 97, 100])).toEqual({ state: 'running' }); // the target may have come before the entry
    });

    it('pays the gap: a stop that is jumped over costs more than the risk', () => {
        expect(run(98, [94, 95, 93, 94])).toMatchObject({ state: 'stop', r: -2 });
        expect(run(100, [94, 95, 93, 94])).toMatchObject({ state: 'stop', r: -1 }); // entered below its own stop
    });

    it('that waits for a close is not entered before one of its own timeframe has closed there', () => {
        const retest = { direction: 'short', entry: 98, stop: 101, target: 92, reason: 'R.', after_close: { side: 'below', price: 98 } } as const;
        const over = { bias: 'bearish', idea: retest } as const;
        // Below for 55 minutes, back above at the hour's close: nothing yet, though the entry was touched.
        expect(scored(over, ...still(11, 97), 99, 99, 98, 99).idea).toEqual({ state: 'waiting' });
        // The hour closes below, the next one comes back to the entry and falls to the target.
        expect(scored(over, ...still(12, 97), 97, [97, 98, 97, 97.5]).idea).toEqual({ state: 'running' });
        expect(scored(over, ...still(12, 97), 97, [97, 98, 97, 97.5], [97, 97, 92, 92]).idea).toEqual({ state: 'target', at: T0 + 15 * MIN5, r: 2 });
        // The stop or the target first, or no such close in time: no trade.
        expect(scored(over, 99, [99, 101, 99, 100], ...still(12, 97)).idea).toEqual({ state: 'missed', at: T0 + MIN5 });
        expect(scored(over, 97, 92).idea).toEqual({ state: 'missed', at: T0 + MIN5 });
        expect(scored(over, ...still(50 * 12 + 1, 99)).idea).toEqual({ state: 'missed', at: T0 + 50 * HOUR });
    });

    it('is entered at once at the market price, and closed at the market when time runs out', () => {
        expect(scored({ idea: { ...long, entry: 100.05 } }, 101).idea).toEqual({ state: 'running' });
        expect(run(98, ...still(50 * 12 - 1, 99), 99)).toEqual({ state: 'expired', at: T0 + 50 * HOUR, r: 0.5 });
    });
});

describe('the sums', () => {
    it('count what settled, and compare it with what was claimed', () => {
        const at = T0;
        const all: Call[] = [
            callOf({ confidence: 0.7, result: { direction: { state: 'right', at }, idea: { state: 'target', at, r: 2 } }, idea: long }),
            callOf({ confidence: 0.5, result: { direction: { state: 'wrong', at }, idea: { state: 'stop', at, r: -1 } }, idea: long }),
            callOf({ result: { direction: { state: 'flat', at }, idea: { state: 'missed', at } }, idea: long }),
            callOf({ result: { direction: { state: 'right', at }, idea: { state: 'running' } }, idea: long }),
            callOf({}),
            callOf({ bias: 'neutral' }),
        ];
        const s = stats(all);
        expect(s).toMatchObject({ calls: 6, judged: 3, right: 2, flat: 1, open: 2, trades: 2, won: 1, r: 1, missed: 1 });
        expect(s.confidence).toBeCloseTo(0.6);
        expect(stats([])).toMatchObject({ judged: 0, confidence: NaN });
    });

    it('know how little a few results prove', () => {
        const [low, high] = likely(6, 10); // Wilson's interval, from a table
        expect([low.toFixed(3), high.toFixed(3)]).toEqual(['0.313', '0.832']);
        expect(likely(0, 0)).toEqual([0, 1]);
    });
});

// ── On a real chart ─────────────────────────────────────────────────────

const DOWN: Conclusion = { ...NOTHING, bias: 'bearish', strategy: { name: 'breakout retest', evidence: 'E.' }, idea: { direction: 'short', entry: 140, stop: 150, target: 110, reason: 'R.' } };
/** 200 hours: up to 140 at hour 100, then down. */
const peak = (step: number): OHLCV[] => candles((200 * HOUR) / step, (i) => 140 - Math.abs((i * step) / HOUR - 100) * 0.4, 0.5, step);
const served = (): Record<string, OHLCV[]> => ({ 'AAA 60': peak(HOUR), 'AAA 5': peak(MIN5) });

function keeper(chart: Vela, kept: Call[] = []) {
    const saved: Call[] = [];
    const record = new TrackRecord({ chart: () => chart, store: { load: () => Promise.resolve(kept), save: (c) => void saved.push(c) } });
    return { record, saved };
}

describe('on a chart', () => {
    beforeEach(() => void vi.useFakeTimers({ toFake: ['Date'], now: T0 + 200 * HOUR }));
    afterEach(() => void vi.useRealTimers());

    it('keeps a conclusion with the market, the price and who made it, and scores it as time passes', async () => {
        const data = served();
        const chart = await chartOf(data);
        const { record, saved } = keeper(chart);
        const control = new ChartControl({ chart: () => chart, record: { keeper: record, by: () => 'Opus' } });
        await control.call('finish', JSON.stringify({ ...DOWN, idea: undefined, bias: 'wrong word' }));
        expect(saved).toEqual([]);
        expect((await control.call('finish', JSON.stringify({ ...DOWN, idea: { ...DOWN.idea, entry: 100, stop: 104, target: 90 } }))).ok).toBe(true);
        const last = data['AAA 60']![199]!;
        expect(saved).toEqual([expect.objectContaining({ symbol: 'test:AAA', timeframe: '60', by: 'Opus', price: last.close, bar: last.time, at: T0 + 200 * HOUR, bias: 'bearish', confidence: 0.6 })]);
        await record.update();
        expect(record.calls()[0]!.result).toBeUndefined(); // no candle yet
        expect(saved).toHaveLength(1);
        // Ten hours later the market has fallen by ten.
        const p = last.close;
        for (let i = 0; i < 120; i += 1) data['AAA 5']!.push({ time: T0 + 200 * HOUR + i * MIN5, open: p - i / 12, high: p - i / 12, low: p - i / 12, close: p - i / 12 });
        vi.setSystemTime(T0 + 210 * HOUR);
        await record.update();
        expect(record.calls()[0]!.result!.direction).toMatchObject({ state: 'right' });
        expect(saved).toHaveLength(2);
        expect(saved[1]).toMatchObject({ id: saved[0]!.id, result: { direction: { state: 'right' } } });
    });

    it('a second conclusion on the same candle corrects the first; another maker or candle does not', async () => {
        const chart = await chartOf(served());
        const { record } = keeper(chart);
        record.add(DOWN, 'Opus');
        record.add({ ...DOWN, confidence: 0.55 }, 'Opus');
        expect(record.calls().map((c) => c.confidence)).toEqual([0.55]);
        record.add(DOWN, 'Sonnet');
        expect(record.calls()).toHaveLength(2);
    });

    it('scores a call made in a replay at once, and during one tells nothing from after it', async () => {
        const chart = await chartOf(served());
        const { record, saved } = keeper(chart, [callOf({ id: 'later', at: T0 + 150 * HOUR })]);
        await chart.replay.start({ from: T0 + 110 * HOUR });
        record.add(DOWN, 'Opus');
        const cursor = chart.replay.state.cursorTime!;
        await record.update();
        expect(record.calls().map((c) => [c.at, c.replay, c.result?.direction?.state])).toEqual([[cursor + HOUR, true, undefined]]);
        chart.replay.stop();
        await record.update();
        expect(record.calls().map((c) => c.id)).toEqual(['later', saved[0]!.id]);
        expect(record.calls()[1]!.result!.direction).toMatchObject({ state: 'right' });
        // Known by now, and hidden again from a replay that starts before it.
        await chart.replay.start({ from: T0 + 111 * HOUR });
        expect(record.calls().map((c) => c.result!.direction!.state)).toEqual(['open']);
    });

    it('asks for the prices of all calls on a market together, and not again at once', async () => {
        const chart = await chartOf(served());
        const { record } = keeper(chart, [callOf({ at: T0 + 199 * HOUR, atr: 99 }), callOf({ id: 'b', by: 'Sonnet', at: T0 + 198 * HOUR, atr: 99 })]);
        const asked = vi.spyOn(chart.data.providerInstance('test')!, 'getBars');
        await record.update();
        await record.update();
        expect(record.calls().map((c) => c.result?.direction?.state)).toEqual(['open', 'open']);
        expect(asked).toHaveBeenCalledOnce();
        vi.setSystemTime(T0 + 200 * HOUR + 61_000);
        await record.update('test:OTHER');
        expect(asked).toHaveBeenCalledOnce();
        await record.update();
        expect(asked).toHaveBeenCalledTimes(2);
    });

    it('says when a market has no prices, and leaves its calls open', async () => {
        const chart = await chartOf(served());
        const { record } = keeper(chart, [callOf({ symbol: 'gone:XYZ' })]);
        await record.update();
        expect([...record.missing]).toEqual(['gone:XYZ']);
        expect(record.calls()[0]!.result).toBeUndefined();
    });

    it('tells the analyst, on request, how its calls went', async () => {
        const chart = await chartOf(served());
        const read = async (record?: TrackRecord): Promise<any> => {
            const out = await new ChartControl({ chart: () => chart, ...(record ? { record: { keeper: record, by: () => 'Opus' } } : {}) }).call('track_record', '{}');
            return out.ok ? out.value : out.error;
        };
        expect(await read()).toContain('No track record');
        expect(await read(keeper(chart).record)).toMatchObject({ calls: 0 });
        const at = T0 + HOUR;
        const past = [
            callOf({ result: { direction: { state: 'right', at }, idea: { state: 'target', at, r: 3 } }, idea: long }),
            callOf({ id: 'b', symbol: 'test:BBB', result: { direction: { state: 'wrong', at } } }),
        ];
        const told = await read(keeper(chart, past).record);
        expect(told.all_markets).toMatchObject({ calls: 2, direction: { judged: 2, right: 1, right_share: '50%', you_claimed: '60%' }, ideas: { entered: 1, total_r: 3 }, note: 'Too few to judge by.' });
        expect(told.this_market.last_calls).toEqual([expect.objectContaining({ made: '2026-01-05T00:00Z', direction_result: 'right', idea_result: { state: 'target', at: '2026-01-05T01:00Z', r: 3 } })]);
    });

    it('shows every call, the sums, and takes the chart to a call', async () => {
        const chart = await chartOf(served());
        const at = T0 + HOUR;
        const { record } = keeper(chart, [callOf({ result: { direction: { state: 'right', at }, idea: { state: 'stop', at, r: -1 } }, idea: long }), callOf({ id: 'b', by: 'Sonnet', bias: 'neutral', replay: true, at: T0 - HOUR })]);
        const show = vi.spyOn(record, 'show').mockResolvedValue();
        const view = recordView(record);
        expect(view.el.textContent).toContain('No calls yet');
        await record.update();
        const rows = (): string[] => [...view.el.querySelectorAll('li')].map((li) => li.textContent!);
        expect(rows()).toEqual([expect.stringMatching(/Bullish.*AAA · 1h.*Right.*60% confident · Opus.*Long, 3\.0 to 1: stopped out, −1\.0R/), expect.stringMatching(/Neutral.*Nothing claimed.*Sonnet · replay/)]);
        expect(view.el.textContent).toContain('100%1 of 1');
        expect(view.el.textContent).toContain('Too early to judge: 1 of the 20');
        view.el.querySelector<HTMLElement>('li button')!.click();
        expect(show).toHaveBeenCalledWith(expect.objectContaining({ id: 'a' }));
        [...view.el.querySelectorAll<HTMLElement>("[role='tab']")].find((t) => t.textContent === 'Replay')!.click();
        await vi.waitFor(() => expect(rows()).toHaveLength(1));
        view.destroy();
    });

    it('compares the strategies, however they were spelled', async () => {
        const chart = await chartOf(served());
        const at = T0 + HOUR;
        const made = (id: string, name: string, r: number): Call => callOf({ id, strategy: { name, evidence: 'E.' }, idea: long, result: { direction: { state: 'right', at }, idea: { state: r > 0 ? 'target' : 'stop', at, r } } });
        const { record } = keeper(chart, [made('a', 'breakout retest', 3), made('b', 'Breakout  Retest long', -1), made('c', 'range edge', -1), callOf({ id: 'd' })]);
        const view = recordView(record);
        await record.update();
        expect(view.el.querySelector("[data-slot='analyst-makers']")!.textContent).toBe('Breakout retest2 of 2 right+2.0RRange edge1 of 1 right−1.0R');
        expect(view.el.querySelector('li')!.textContent).toContain('Breakout retest, long, 3.0 to 1: target hit, +3.0R');
        view.destroy();
        const out = await new ChartControl({ chart: () => chart, record: { keeper: record, by: () => 'Opus' } }).call('track_record', '{}');
        expect((out as { value: any }).value.by_strategy).toEqual([{ strategy: 'Breakout retest', entered: 2, made_money: 1, total_r: 2 }, { strategy: 'Range edge', entered: 1, made_money: 0, total_r: -1 }]);
    });
});

it('reads candles fine enough to tell what came first', () => {
    expect(['1', '15', '60', '240', 'D', 'W'].map(scoringTimeframe)).toEqual(['1', '1', '5', '15', '60', '240']);
});
