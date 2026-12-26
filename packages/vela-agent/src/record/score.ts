// Whether a call came true, by rules fixed before the outcome is known. A pure function of the
// call and the candles after it. Where a candle leaves the order of events open, the call loses.
import { timeframeToMs, type OHLCV } from '@luxalgo/vela';
import { playOut } from '../market/trade';
import type { Conclusion } from '../tools';

/** How far price must go, in average candles (ATR) of the call's timeframe, to settle a direction. */
export const MOVE_ATR = 2;
/** How many candles of its timeframe a call has to come true. */
export const HORIZON = 50;
/** An entry this close to the price, in average candles, is one at the market. */
const AT_MARKET_ATR = 0.1;

export interface Call extends Conclusion {
    id: string;
    /** When it was made, epoch ms. In a replay, the end of the last candle shown. */
    at: number;
    /** `provider:ticker`, so that it is found again whatever else is registered. */
    symbol: string;
    timeframe: string;
    /** The last candle it saw, by its opening time, and that candle's close. */
    bar: number;
    price: number;
    atr: number;
    /** Who made it: a model, or an agent outside the page. */
    by: string;
    /** Made on past candles, whose outcome the market already knew. */
    replay?: boolean;
    result?: Result;
}

/** `flat`: neither way within the horizon. */
export type Direction = { state: 'open' } | { state: 'right' | 'wrong' | 'flat'; at: number };
/**
 * `missed`: the market went to the target, or to the stop, without the entry, or never came to it.
 * `expired`: entered, and closed at the market when the horizon ended. `r` is the result in
 * multiples of what the stop put at risk.
 */
export type IdeaResult = { state: 'waiting' | 'running' } | { state: 'missed'; at: number } | { state: 'target' | 'stop' | 'expired'; at: number; r: number };

export interface Result {
    /** Absent for a neutral call, which claims nothing. */
    direction?: Direction;
    idea?: IdeaResult;
}

/** `Breakout retest`, however the model wrote it. */
export function strategyOf(c: Call): string {
    const name = (c.strategy?.name ?? '').trim().toLowerCase().replace(/\s+/g, ' ').replace(/ (long|short)$/, '');
    return name.charAt(0).toUpperCase() + name.slice(1);
}

/** What is settled stays so: it has a time. */
export const settled = (r: Direction | IdeaResult | undefined): boolean => r === undefined || 'at' in r;

/** Score a call on candles of `timeframe`, which may be finer than its own. Only those that opened after the call count. */
export function score(call: Call, candles: readonly OHLCV[], timeframe: string): Result {
    const after = candles.filter((b) => b.time >= call.at);
    const size = timeframeToMs(timeframe);
    return {
        ...(call.bias === 'neutral' ? {} : { direction: direction(call, after, size) }),
        ...(call.idea ? { idea: idea(call, call.idea, after, size) } : {}),
    };
}

/** Counts candles of the call's timeframe, by the periods in which the market traded. */
function counter(timeframe: string): (time: number) => number {
    const ms = timeframeToMs(timeframe);
    let last = NaN;
    let count = 0;
    return (time) => {
        const period = Math.floor(time / ms);
        if (period !== last) count += 1;
        last = period;
        return count;
    };
}

function direction(call: Call, after: readonly OHLCV[], size: number): Direction {
    const s = call.bias === 'bullish' ? 1 : -1;
    const move = MOVE_ATR * call.atr;
    const count = counter(call.timeframe);
    for (const b of after) {
        if (count(b.time) > HORIZON) return { state: 'flat', at: b.time };
        const at = b.time + size;
        const gap = (b.open - call.price) * s;
        if (Math.abs(gap) >= move) return { state: gap > 0 ? 'right' : 'wrong', at };
        const [best, worst] = s > 0 ? [b.high, b.low] : [b.low, b.high];
        if ((call.price - worst) * s >= move) return { state: 'wrong', at };
        if ((best - call.price) * s >= move) return { state: 'right', at };
    }
    return { state: 'open' };
}

/**
 * The first candle after the close an idea waits for, and that close. `null` while there is none.
 * An index of -1: it did not come in time, or the market reached the stop or the target first; `price` is then the time.
 */
function trigger(call: Call, plan: { direction: 'long' | 'short'; stop: number; target: number }, first: { side: 'above' | 'below'; price: number }, after: readonly OHLCV[]): { index: number; price: number } | null {
    const nth = counter(call.timeframe);
    const ms = timeframeToMs(call.timeframe);
    const [low, high] = plan.direction === 'long' ? [plan.stop, plan.target] : [plan.target, plan.stop];
    for (let i = 0; i < after.length; i += 1) {
        const b = after[i]!;
        if (nth(b.time) > HORIZON) return { index: -1, price: b.time };
        // A candle of the call's timeframe has closed once one of the next has opened.
        const next = after[i + 1];
        const closes = next !== undefined && Math.floor(next.time / ms) !== Math.floor(b.time / ms);
        if (b.low <= low || b.high >= high) return { index: -1, price: b.time };
        if (closes && (first.side === 'above' ? b.close > first.price : b.close < first.price)) return { index: i + 1, price: b.close };
    }
    return null;
}

function idea(call: Call, plan: NonNullable<Call['idea']>, after: readonly OHLCV[], size: number): IdeaResult {
    const on = plan.after_close ? trigger(call, plan, plan.after_close, after) : { index: 0, price: call.price };
    if (on === null) return { state: 'waiting' };
    if (on.index < 0) return { state: 'missed', at: on.price };
    const out = playOut(plan, after, on.index, {
        price: on.price,
        atMarket: Math.abs(on.price - plan.entry) <= AT_MARKET_ATR * call.atr,
        wait: HORIZON,
        hold: HORIZON,
        count: () => {
            const nth = counter(call.timeframe);
            return (b) => nth(b.time);
        },
    });
    if (!('index' in out)) return { state: out.state };
    const at = after[out.index]!.time + (out.atOpen ? 0 : size);
    return out.state === 'missed' ? { state: 'missed', at } : { state: out.state, at, r: out.r };
}

export interface Stats {
    calls: number;
    /** Directions that settled one way or the other, and those that were right. */
    judged: number;
    right: number;
    /** What the judged calls claimed on average, 0 to 1; `NaN` without any. */
    confidence: number;
    flat: number;
    open: number;
    /** Trade ideas that were entered and are over, those that made money, and all their results together. */
    trades: number;
    won: number;
    r: number;
    missed: number;
}

export function stats(calls: readonly Call[]): Stats {
    const out: Stats = { calls: calls.length, judged: 0, right: 0, confidence: NaN, flat: 0, open: 0, trades: 0, won: 0, r: 0, missed: 0 };
    let claimed = 0;
    for (const { result, confidence, bias, idea: plan } of calls) {
        const d = result?.direction;
        const i = result?.idea;
        if (d?.state === 'right' || d?.state === 'wrong') {
            out.judged += 1;
            claimed += confidence;
            if (d.state === 'right') out.right += 1;
        } else if (d?.state === 'flat') out.flat += 1;
        if ((bias !== 'neutral' && (!d || d.state === 'open')) || (plan && (!i || !settled(i)))) out.open += 1;
        if (i && 'r' in i) {
            out.trades += 1;
            out.r += i.r;
            if (i.r > 0) out.won += 1;
        } else if (i?.state === 'missed') out.missed += 1;
    }
    if (out.judged) out.confidence = claimed / out.judged;
    return out;
}

/** The share of successes that `n` tries are consistent with, 95% (Wilson). */
export function likely(successes: number, n: number): [number, number] {
    if (n === 0) return [0, 1];
    const z = 1.96;
    const p = successes / n;
    const mid = (p + (z * z) / (2 * n)) / (1 + (z * z) / n);
    const half = (z / (1 + (z * z) / n)) * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n));
    return [Math.max(0, mid - half), Math.min(1, mid + half)];
}
