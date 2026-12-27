// The replay test: the analyst works on past charts that end at a fixed moment, and what it says is
// scored like any other call, beside simple rules on the same charts.
import { timeframeToMs, type OHLCV } from '@luxalgo/vela';
import { atrSeries } from '../market/measure';
import { HORIZON, score, stats, type Call, type Result, type Stats } from '../record/score';
import type { Conclusion } from '../tools';

export { sealed } from './sealed';

export interface ReplayCase {
    id: string;
    ticker: string;
    timeframe: string;
    /** The moment the chart ends, epoch ms. */
    until: number;
}

export interface ReplayPlan {
    tickers: readonly string[];
    timeframe: string;
    from: number;
    /** Hours between two cases. No divisor of 24, or every case falls on the same hours of the day. */
    everyHours: number;
    count: number;
}

/** One case per moment, the markets in turn: cases at one time on related markets are nearly one case. */
export function replayCases({ tickers, timeframe, from, everyHours, count }: ReplayPlan): ReplayCase[] {
    return Array.from({ length: count }, (_, i) => {
        const until = from + i * everyHours * 3_600_000;
        const ticker = tickers[i % tickers.length]!;
        return { id: `${ticker}-${timeframe}-${new Date(until).toISOString().slice(0, 13)}`, ticker, timeframe, until };
    });
}

/** The candles a case is scored on: from its end to the last moment an idea on `timeframe` can still run. */
export function scoredSpan({ until }: ReplayCase, timeframe: string): { from: number; to: number } {
    return { from: until, to: until + (2 * HORIZON + 2) * timeframeToMs(timeframe) };
}

const TREND = 50;
const STOP_ATR = 1.5;
const TARGET_ATR = 3;

/** Who is compared: the analyst, and rules that need no analyst. */
export const CONTENDERS = {
    analyst: 'The analyst',
    side: "The analyst's side, plain trade",
    trend: 'With the trend',
    against: 'Against the trend',
} as const;
export type Contender = keyof typeof CONTENDERS;

export interface Outcome {
    case: ReplayCase;
    calls: Record<Contender, Call>;
}

/**
 * Score one case. `before`: candles of the case's timeframe up to its end. `after`: finer candles from
 * there on. Direction is judged on the case's own timeframe, for all alike; an idea on the timeframe it
 * was made on, because that is whose closes it may wait for.
 */
export function judgeCase(c: ReplayCase, said: Conclusion & { timeframe: string }, before: readonly OHLCV[], after: readonly OHLCV[], afterTimeframe: string, cost: number): Outcome {
    const last = before[before.length - 1]!;
    const atr = atrSeries(before)[before.length - 1]!;
    const base = { id: c.id, at: c.until, symbol: c.ticker, bar: last.time, price: last.close, atr, by: '', replay: true };
    const scored = (call: Call): Call => {
        const { direction } = score({ ...call, idea: undefined, timeframe: c.timeframe }, after, afterTimeframe);
        const { idea } = score({ ...call, bias: 'neutral' }, after, afterTimeframe);
        return { ...call, result: { ...(direction ? { direction } : {}), ...(idea ? { idea: paid(idea, call, cost) } : {}) } };
    };
    const plain = (bias: Conclusion['bias']): Call => {
        const s = bias === 'bullish' ? 1 : -1;
        const idea = { direction: s > 0 ? ('long' as const) : ('short' as const), entry: last.close, stop: last.close - s * STOP_ATR * atr, target: last.close + s * TARGET_ATR * atr, reason: '' };
        return scored({ ...base, timeframe: c.timeframe, bias, confidence: 0.5, summary: '', invalidation: '', levels: [], ...(bias === 'neutral' ? {} : { idea }) });
    };
    const up = last.close >= before[Math.max(0, before.length - 1 - TREND)]!.close;
    return {
        case: c,
        calls: {
            analyst: scored({ ...said, ...base }),
            side: plain(said.bias),
            trend: plain(up ? 'bullish' : 'bearish'),
            against: plain(up ? 'bearish' : 'bullish'),
        },
    };
}

/** A result after costs: they weigh more the nearer the stop is. */
function paid(result: NonNullable<Result['idea']>, call: Call, cost: number): NonNullable<Result['idea']> {
    if (!('r' in result) || !call.idea) return result;
    const { entry, stop } = call.idea;
    return { ...result, r: result.r - (cost * entry) / Math.abs(entry - stop) };
}

export interface Standing extends Stats {
    /** The average result over all cases, where no trade counts as 0. */
    perCase: number;
    /** How much more the analyst made per case, and the range 95% of such tests would put it in. */
    lead?: { mean: number; low: number; high: number };
}

const made = (c: Call): number => (c.result?.idea && 'r' in c.result.idea ? c.result.idea.r : 0);

export function standings(outcomes: readonly Outcome[]): Record<Contender, Standing> {
    const of = (who: Contender): Standing => {
        const calls = outcomes.map((o) => o.calls[who]);
        const s = stats(calls);
        return { ...s, perCase: s.r / Math.max(1, calls.length), ...(who === 'analyst' ? {} : { lead: spread(outcomes.map((o) => made(o.calls.analyst) - made(o.calls[who]))) }) };
    };
    return { analyst: of('analyst'), side: of('side'), trend: of('trend'), against: of('against') };
}

/** The mean of paired differences with its 95% range. */
export function spread(d: readonly number[]): { mean: number; low: number; high: number } {
    const n = d.length;
    const mean = d.reduce((a, v) => a + v, 0) / Math.max(1, n);
    if (n < 2) return { mean, low: -Infinity, high: Infinity };
    const sd = Math.sqrt(d.reduce((a, v) => a + (v - mean) ** 2, 0) / (n - 1));
    // Student's t for few cases, near enough from five on.
    const half = ((1.96 + 2.5 / (n - 1)) * sd) / Math.sqrt(n);
    return { mean, low: mean - half, high: mean + half };
}
