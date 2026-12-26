import type { OHLCV } from '@luxalgo/vela';

export interface Plan {
    direction: 'long' | 'short';
    entry: number;
    stop: number;
    target: number;
}

/** `r` is the result in multiples of the planned risk. `index` is the candle it was settled on. */
export type Played =
    | { state: 'waiting' }
    | { state: 'running'; entered: number }
    /** `atOpen`: known when the candle opened, not during it. */
    | { state: 'missed'; index: number; atOpen: boolean }
    | { state: 'target' | 'stop' | 'expired'; entered: number; index: number; atOpen: boolean; r: number };

export interface PlayOptions {
    /** The price when the plan was made: tells whether the entry was jumped over. */
    price: number;
    /** Entered from the start, at the entry price. */
    atMarket?: boolean;
    /** How long it waits for its entry, and then how long it may run, in candles as `count` counts them. */
    wait: number;
    hold: number;
    /** A new count, that says of each candle it is given which one it is. Default: plainly. */
    count?: () => (bar: OHLCV) => number;
}

const plainly = (): (() => number) => {
    let n = 0;
    return () => (n += 1);
};

/**
 * What became of a trade plan on the candles from `start` on. The entry comes first, then the stop
 * or the target. Where a candle leaves open which came first, the trade loses.
 */
export function playOut(plan: Plan, bars: readonly OHLCV[], start: number, { price, atMarket, wait, hold, count = plainly }: PlayOptions): Played {
    const s = plan.direction === 'long' ? 1 : -1;
    const risk = Math.abs(plan.entry - plan.stop);
    const reached = (p: number, line: number): boolean => (p - line) * s >= 0;
    let fill = atMarket ? plan.entry : null;
    let entered = start;
    let nth = count();
    let before = price;
    for (let i = start; i < bars.length; i += 1) {
        const b = bars[i]!;
        const n = nth(b);
        const [best, worst] = s > 0 ? [b.high, b.low] : [b.low, b.high];
        let opened = true; // whether the whole candle came after the entry
        if (fill === null) {
            if (n > wait || reached(b.open, plan.target)) return { state: 'missed', index: i, atOpen: true };
            if ((before - plan.entry) * (b.open - plan.entry) <= 0) fill = b.open;
            else if (b.low <= plan.entry && b.high >= plan.entry) {
                fill = plan.entry;
                opened = false;
            } else if (reached(best, plan.target) || !reached(worst, plan.stop)) return { state: 'missed', index: i, atOpen: false };
            before = b.close;
            if (fill === null) continue;
            entered = i;
            nth = count();
            nth(b);
        } else if (n > hold) return { state: 'expired', entered, index: i, atOpen: true, r: ((b.open - fill) * s) / risk };
        const end = (state: 'target' | 'stop', r: number): Played => ({ state, entered, index: i, atOpen: false, r });
        // Opened past the stop, the trade ends at the price there was, not at the one it wanted.
        if (opened && !reached(b.open, plan.stop)) return end('stop', Math.min(-1, ((b.open - fill) * s) / risk));
        if (reached(plan.stop, worst)) return end('stop', ((plan.stop - fill) * s) / risk);
        if (opened && reached(best, plan.target)) return end('target', ((plan.target - fill) * s) / risk);
    }
    return fill === null ? { state: 'waiting' } : { state: 'running', entered };
}
