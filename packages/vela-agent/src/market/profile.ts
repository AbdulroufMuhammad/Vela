import type { OHLCV } from '@luxalgo/vela';

export interface VolumeProfile {
    /** The price most volume traded at. */
    poc: number;
    /** The band around it that holds 70% of the volume. */
    valueHigh: number;
    valueLow: number;
    /** Other prices with much volume, which tend to hold price, and with little, which it crosses fast. */
    highNodes: number[];
    lowNodes: number[];
}

/** Volume by price, each bar's spread evenly over its range; `null` without volume. */
export function volumeProfile(bars: readonly OHLCV[], rows = 60): VolumeProfile | null {
    const low = Math.min(...bars.map((b) => b.low));
    const high = Math.max(...bars.map((b) => b.high));
    const total = bars.reduce((a, b) => a + (b.volume ?? 0), 0);
    if (!(high > low) || !(total > 0)) return null;
    const step = (high - low) / rows;
    const at = (price: number): number => Math.min(rows - 1, Math.max(0, Math.floor((price - low) / step)));
    const sums = new Array<number>(rows).fill(0);
    for (const b of bars) {
        const [from, to] = [at(b.low), at(b.high)];
        for (let i = from; i <= to; i += 1) sums[i]! += (b.volume ?? 0) / (to - from + 1);
    }
    const price = (i: number): number => low + (i + 0.5) * step;
    const poc = sums.indexOf(Math.max(...sums));
    let [lo, hi] = [poc, poc];
    let held = sums[poc]!;
    while (held < total * 0.7) {
        const up = sums[hi + 1] ?? -1;
        const down = sums[lo - 1] ?? -1;
        if (up >= down) held += sums[(hi += 1)]!;
        else held += sums[(lo -= 1)]!;
    }
    // Smoothed over five rows, so that a node is a hill or a valley and not one odd row.
    const smooth = sums.map((_, i) => {
        const part = sums.slice(Math.max(0, i - 2), i + 3);
        return part.reduce((a, v) => a + v, 0) / part.length;
    });
    const mean = total / rows;
    const nodes = (sign: 1 | -1): number[] =>
        smooth.flatMap((v, i) => {
            if (i < 3 || i > rows - 4 || Math.abs(i - poc) < 4) return [];
            const peak = smooth.slice(i - 3, i + 4).every((o, k) => k === 3 || (sign * (v - o) >= 0 && (k > 3 || v !== o)));
            return peak && (sign > 0 ? v > mean * 1.2 : v < mean * 0.6) ? [price(i)] : [];
        });
    return { poc: price(poc), valueHigh: low + (hi + 1) * step, valueLow: low + lo * step, highNodes: nodes(1), lowNodes: nodes(-1) };
}
