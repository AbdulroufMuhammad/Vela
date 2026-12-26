// What followed the moments of the past that looked most like now. Not a forecast of the price:
// how often each thing happened, next to how often it happens anyway.
import { marketState } from '../market/state';
import type { Past } from './backtest';

const SEEN = 400;
const MOST = 60;
const FEWEST = 20;

/** A moment as a point: near points are alike. Each number is scaled so that 1 is a clear difference. */
function look(past: Past, i: number): number[] | null {
    const m = marketState(past.bars.slice(Math.max(0, i + 1 - SEEN), i + 1));
    const rsi = past.book.read('rsi(14)').values[i]!;
    if (!m || !Number.isFinite(rsi)) return null;
    const bound = (v: number, by: number): number => Math.max(-3, Math.min(3, v / by));
    return [bound(m.moveAtr, 4), bound(m.recentMoveAtr, 3), m.rangePosition * 3, bound(Math.log(m.atrRatio), 0.3), (rsi - 50) / 15];
}

export interface Odds {
    /** Moments counted. */
    cases: number;
    /** Shares that went 2 average candles up first, or down first; the rest did neither in time. */
    up: number;
    down: number;
    /** Where price stood at the end, in average candles from where it was: the 10th, 25th, 50th, 75th and 90th of 100. */
    end: number[];
    /** For each asked distance, the share that touched it. */
    touched: number[];
}

export interface Outlook {
    similar: Odds | null;
    any: Odds;
}

/** `distances`: prices to ask about, in average candles from the last close. */
export function outlook(past: Past, horizon: number, distances: readonly number[] = []): Outlook | null {
    const { bars, book } = past;
    const atr = book.read('atr(14)').values;
    const now = look(past, bars.length - 1);
    if (!now) return null;
    const moments: Array<{ i: number; far: number }> = [];
    const every = Math.max(1, Math.floor(bars.length / 1500));
    for (let i = 100; i < bars.length - horizon; i += every) {
        const then = look(past, i);
        if (then) moments.push({ i, far: Math.hypot(...then.map((v, k) => v - now[k]!)) });
    }
    if (moments.length === 0) return null;
    // Two moments a few candles apart are one moment: they share what followed.
    const near: number[] = [];
    for (const m of [...moments].sort((a, b) => a.far - b.far)) {
        if (near.length >= MOST || m.far > 2) break;
        if (near.every((i) => Math.abs(i - m.i) >= horizon / 2)) near.push(m.i);
    }

    const follow = (at: readonly number[]): Odds => {
        const ends: number[] = [];
        const hits = distances.map(() => 0);
        let up = 0;
        let down = 0;
        for (const i of at) {
            const from = bars[i]!.close;
            const width = atr[i]!;
            let first = 0;
            let high = -Infinity;
            let low = Infinity;
            for (let j = i + 1; j <= i + horizon; j += 1) {
                high = Math.max(high, (bars[j]!.high - from) / width);
                low = Math.min(low, (bars[j]!.low - from) / width);
                // A candle that spans both says nothing about which came first.
                if (!first && (high >= 2 || low <= -2)) first = high >= 2 && low <= -2 ? NaN : high >= 2 ? 1 : -1;
            }
            if (first === 1) up += 1;
            else if (first === -1) down += 1;
            distances.forEach((d, k) => void (hits[k]! += d >= 0 ? Number(high >= d) : Number(low <= d)));
            ends.push((bars[i + horizon]!.close - from) / width);
        }
        ends.sort((a, b) => a - b);
        return { cases: at.length, up: up / at.length, down: down / at.length, end: [0.1, 0.25, 0.5, 0.75, 0.9].map((q) => ends[Math.round(q * (ends.length - 1))]!), touched: hits.map((h) => h / at.length) };
    };

    const any = follow(moments.map((m) => m.i));
    return { similar: near.length < FEWEST ? null : follow(near), any };
}
