// The best mix of entry, stop and target for one trade: every price in it has a turning point
// behind it, and every mix is worth what the same distances made from past moments.
import type { OHLCV } from '@luxalgo/vela';
import { atrSeries, levels } from './measure';
import { stopPlaces, type StopPlace } from './stops';
import { playOut, type Plan } from './trade';

export interface Candidate extends Plan {
    behind: StopPlace['behind'];
    rewardToRisk: number;
    /** The share of past moments from which such an entry was reached before the trade was off. */
    filled: number;
    won: number;
    /** After costs, in multiples of the risk, for those that were entered. */
    average: number;
    /** How far `average` may be off by chance (one standard error, for starts that share candles). */
    error: number;
    trades: number;
}

const WAIT = 50;
const HOLD = 100;
const EVERY = 4;
/** Less reward than this is not worth the risk of being wrong about the rest. */
const LEAST = 1.5;
const FARTHEST_TARGET = 8;

/** The same distances from past moments, in average candles of each moment. */
export function worth(plan: Plan, price: number, bars: readonly OHLCV[], atr: readonly number[], cost: number): Pick<Candidate, 'filled' | 'won' | 'average' | 'error' | 'trades'> {
    const now = atr[bars.length - 1]!;
    const results: number[] = [];
    let starts = 0;
    let candles = 0;
    for (let i = 50; i < bars.length - 1; i += EVERY) {
        const from = bars[i]!.close;
        const at = (p: number): number => from + ((p - price) / now) * atr[i]!;
        const then: Plan = { direction: plan.direction, entry: at(plan.entry), stop: at(plan.stop), target: at(plan.target) };
        const atMarket = Math.abs(plan.entry - price) < 0.05 * now;
        const out = playOut(then, bars, i + 1, { price: from, atMarket, wait: WAIT, hold: HOLD });
        if (!('index' in out)) continue;
        starts += 1;
        if (out.state === 'missed') continue;
        results.push(out.r - (cost * then.entry) / Math.abs(then.entry - then.stop));
        candles += out.index - out.entered + 1;
    }
    const n = results.length;
    const average = n ? results.reduce((a, r) => a + r, 0) / n : NaN;
    // Trades that run at the same time are one piece of evidence, not several.
    const apart = Math.max(1, n / Math.max(1, candles / n / EVERY));
    const spread = n > 1 ? Math.sqrt(results.reduce((a, r) => a + (r - average) ** 2, 0) / (n - 1)) : Infinity;
    return { filled: starts ? n / starts : 0, won: n ? results.filter((r) => r > 0).length / n : NaN, average, error: spread / Math.sqrt(apart), trades: n };
}

export interface PlanOptions {
    direction: Plan['direction'];
    /** Where the trade is thought to begin. Better prices near it are tried too. */
    entry: number;
    cost: number;
    /** Candles of a smaller timeframe, for nearer turning points. */
    finer?: { timeframe: string; bars: readonly OHLCV[] };
    timeframe: string;
}

/**
 * Candidates, the best first. Best is the most reward for the risk among those whose past average is
 * not clearly behind the best average: beyond that the past cannot tell them apart.
 */
export function plans(bars: readonly OHLCV[], { direction, entry, cost, finer, timeframe }: PlanOptions): Candidate[] {
    const atr = atrSeries(bars);
    const now = atr[bars.length - 1]!;
    const price = bars[bars.length - 1]!.close;
    const long = direction === 'long';
    const s = long ? 1 : -1;
    const near = levels(bars, 3).map((l) => l.price);
    const entries = [entry, ...near.filter((p) => (entry - p) * s > 0.25 * now && (entry - p) * s <= 1.5 * now)].slice(0, 4);
    const sets = [{ timeframe, bars }, ...(finer ? [finer] : [])];
    const out: Candidate[] = [];
    for (const e of entries) {
        for (const { stop, behind } of stopPlaces(sets, long, e, now)) {
            const risk = Math.abs(e - stop);
            // Just before the level: the other side waits there too.
            const targets = near.map((p) => p - s * 0.1 * now).filter((t) => (t - e) * s >= LEAST * risk && (t - e) * s <= FARTHEST_TARGET * now);
            for (const target of targets) {
                const plan: Plan = { direction, entry: e, stop, target };
                out.push({ ...plan, behind, rewardToRisk: Math.abs(target - e) / risk, ...worth(plan, price, bars, atr, cost) });
            }
        }
    }
    const usable = out.filter((c) => c.trades >= 40 && c.filled >= 0.2);
    const top = usable.reduce<Candidate | null>((a, c) => (!a || c.average > a.average ? c : a), null);
    if (!top) return [];
    const good = (c: Candidate): boolean => c.average >= top.average - top.error;
    return usable.sort((a, b) => Number(good(b)) - Number(good(a)) || b.rewardToRisk - a.rewardToRisk);
}
