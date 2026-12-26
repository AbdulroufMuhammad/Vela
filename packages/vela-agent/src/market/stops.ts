import type { OHLCV } from '@luxalgo/vela';
import { pivots } from './measure';

export interface StopPlace {
    stop: number;
    /** The turning point it hides behind. */
    behind: { price: number; time: number; timeframe: string };
}

/** Nearer than this, in average candles, is ordinary noise; farther pays for room nothing asked for. */
const NEAREST = 0.6;
const FARTHEST = 3;
const RECENT = 120;

/**
 * Where a stop for this entry has a reason to be: just past the recent turning points on its losing
 * side, nearest first. `sets` holds the candles of each timeframe to look on, `atr` is that of the first.
 */
export function stopPlaces(sets: ReadonlyArray<{ timeframe: string; bars: readonly OHLCV[] }>, long: boolean, entry: number, atr: number): StopPlace[] {
    const s = long ? 1 : -1;
    const all = sets
        .flatMap(({ timeframe, bars }) => pivots(bars.slice(-RECENT), 3).map((p) => ({ ...p, timeframe })))
        .filter((p) => p.kind === (long ? 'low' : 'high'))
        .map((p) => ({ stop: p.price - s * 0.15 * atr, behind: { price: p.price, time: p.time, timeframe: p.timeframe } }))
        .filter((p) => (entry - p.stop) * s >= NEAREST * atr && (entry - p.stop) * s <= FARTHEST * atr)
        .sort((a, b) => (b.stop - a.stop) * s);
    const out: StopPlace[] = [];
    let first = NaN;
    for (const p of all) {
        // Turning points at one price are one place, and the stop belongs past all of them.
        if (Math.abs(first - p.stop) < 0.3 * atr) out[out.length - 1] = p;
        else {
            out.push(p);
            first = p.stop;
        }
    }
    return out.slice(0, 4);
}
