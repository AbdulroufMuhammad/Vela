// Where orders are likely to rest, and where price left in a hurry.
import type { OHLCV } from '@luxalgo/vela';
import { pivots, usualAtr, type Pivot } from './measure';

export interface Zone {
    side: 'bullish' | 'bearish';
    top: number;
    bottom: number;
    time: number;
    /** A gap as it was before price traded back into it, when it did. */
    whole?: { top: number; bottom: number };
}

/**
 * Fair value gaps: three bars whose outer two do not overlap. What later bars traded back into is
 * cut off, and a gap that was filled is gone, so each one is what is left of it now.
 */
export function openGaps(bars: readonly OHLCV[], minAtr = 0.3): Zone[] {
    const atr = usualAtr(bars);
    const out: Zone[] = [];
    for (let i = 1; i < bars.length - 1; i += 1) {
        const a = bars[i - 1]!;
        const c = bars[i + 1]!;
        const up = c.low > a.high;
        if (!up && c.high >= a.low) continue;
        let top = up ? c.low : a.low;
        let bottom = up ? a.high : c.high;
        if (top - bottom < atr * minAtr) continue;
        const whole = { top, bottom };
        for (let j = i + 2; j < bars.length && top > bottom; j += 1) {
            if (up) top = Math.min(top, bars[j]!.low);
            else bottom = Math.max(bottom, bars[j]!.high);
        }
        if (top - bottom >= atr * minAtr * 0.5) out.push({ side: up ? 'bullish' : 'bearish', top, bottom, time: bars[i]!.time, ...(whole.top !== top || whole.bottom !== bottom ? { whole } : {}) });
    }
    return out;
}

/**
 * Order blocks: the last candle against the move before price ran at least two average ranges in
 * three bars. One that a later candle closed through no longer holds.
 */
export function orderBlocks(bars: readonly OHLCV[]): Zone[] {
    const atr = usualAtr(bars);
    const out: Zone[] = [];
    for (let i = 0; i < bars.length - 3; i += 1) {
        const b = bars[i]!;
        const run = bars[i + 3]!.close - b.close;
        const up = run > 0;
        if (Math.abs(run) < atr * 2 || b.close === b.open || b.close > b.open === up) continue;
        // The run starts here only when the next candle already goes its way.
        const n = bars[i + 1]!;
        if (n.close > n.open !== up) continue;
        const lost = bars.slice(i + 4).some((x) => (up ? x.close < b.low : x.close > b.high));
        if (!lost) out.push({ side: up ? 'bullish' : 'bearish', top: b.high, bottom: b.low, time: b.time });
    }
    return out;
}

export interface Pool {
    side: 'above' | 'below';
    price: number;
    times: number[];
}

/** Equal highs (lows) that price has not gone past since: where stops gather. */
export function pools(bars: readonly OHLCV[], strength = 3): Pool[] {
    const near = usualAtr(bars) * 0.15;
    const out: Pool[] = [];
    for (const kind of ['high', 'low'] as const) {
        const up = kind === 'high';
        const open = pivots(bars, strength).filter((p) => p.kind === kind && !bars.slice(p.index + 1).some((b) => (up ? b.high > p.price + near : b.low < p.price - near)));
        const used = new Set<Pivot>();
        for (const p of open) {
            if (used.has(p)) continue;
            const group = open.filter((q) => !used.has(q) && Math.abs(q.price - p.price) <= near);
            if (group.length < 2) continue;
            group.forEach((q) => used.add(q));
            const prices = group.map((q) => q.price);
            out.push({ side: up ? 'above' : 'below', price: up ? Math.max(...prices) : Math.min(...prices), times: group.map((q) => q.time) });
        }
    }
    return out;
}

export interface Sweep {
    side: 'above' | 'below';
    /** The swing whose stops were taken. */
    level: number;
    levelTime: number;
    /** The bar that went past it and closed back. */
    time: number;
    extreme: number;
}

/** Bars that went past a standing swing and closed back on the other side of it. */
export function sweeps(bars: readonly OHLCV[], strength = 3): Sweep[] {
    const out: Sweep[] = [];
    for (const p of pivots(bars, strength)) {
        const up = p.kind === 'high';
        // Only the first bar past a swing meets its stops.
        const first = bars.findIndex((b, i) => i > p.index + strength && (up ? b.high > p.price : b.low < p.price));
        const b = bars[first];
        if (b && (up ? b.close < p.price : b.close > p.price)) out.push({ side: up ? 'above' : 'below', level: p.price, levelTime: p.time, time: b.time, extreme: up ? b.high : b.low });
    }
    return out.sort((a, b) => a.time - b.time);
}

export interface PeriodLevel {
    name: string;
    price: number;
    /** The start of the period it comes from. */
    time: number;
}

const DAY = 86_400_000;
/** The Monday 00:00 UTC of a time: the epoch began on a Thursday. */
const weekOf = (t: number): number => Math.floor((t / DAY + 3) / 7) * 7 * DAY - 3 * DAY;

/** The highs and lows of the previous UTC day and week, and today's open. Needs bars finer than the period. */
export function periodLevels(bars: readonly OHLCV[]): PeriodLevel[] {
    const last = bars[bars.length - 1];
    if (!last) return [];
    const step = bars.length > 1 ? last.time - bars[bars.length - 2]!.time : 0;
    const out: PeriodLevel[] = [];
    for (const [name, startOf, length] of [['day', (t: number) => Math.floor(t / DAY) * DAY, DAY], ['week', weekOf, 7 * DAY]] as const) {
        if (step >= length) continue;
        const now = startOf(last.time);
        const before = bars.filter((b) => b.time < now);
        const from = before.length ? startOf(before[before.length - 1]!.time) : now;
        // A period the first loaded bar cuts into has an unknown high and low.
        if (before.length === 0 || bars[0]!.time > from) continue;
        const prior = before.filter((b) => b.time >= from);
        out.push({ name: `previous ${name} high`, price: Math.max(...prior.map((b) => b.high)), time: from });
        out.push({ name: `previous ${name} low`, price: Math.min(...prior.map((b) => b.low)), time: from });
        out.push({ name: `${name} open`, price: bars.find((b) => b.time >= now)!.open, time: now });
    }
    return out;
}
