// Market structure: the sequence of highs and lows, and the closes that broke it.
import type { OHLCV } from '@luxalgo/vela';
import { alternating, pivots, type Swing } from './measure';

export interface StructureEvent {
    /** `break`: a close past the last swing in the trend's direction. `change`: the first one against it. */
    kind: 'break' | 'change';
    direction: 'up' | 'down';
    /** The bar that closed past the level. */
    time: number;
    /** The swing that gave way. */
    level: number;
    levelTime: number;
}

export interface Structure {
    trend: 'up' | 'down' | null;
    swings: Array<Swing & { label: 'HH' | 'LH' | 'EH' | 'HL' | 'LL' | 'EL' | null }>;
    events: StructureEvent[];
    /** The swing whose loss, on a close, turns the trend. */
    invalidation: Swing | null;
}

export function structure(bars: readonly OHLCV[], strength = 3): Structure {
    const points = pivots(bars, strength);
    const events: StructureEvent[] = [];
    let trend: 'up' | 'down' | null = null;
    let high: Swing | null = null;
    let low: Swing | null = null;
    // The last low (high) seen before the latest break: what the trend stands on.
    let base: Swing | null = null;
    let next = 0;
    for (let i = 0; i < bars.length; i += 1) {
        // A pivot counts from the bar that confirmed it, as it did at the time.
        for (; next < points.length && points[next]!.index + strength <= i; next += 1) {
            const p = points[next]!;
            if (p.kind === 'high') high = p;
            else low = p;
        }
        const { close, time } = bars[i]!;
        const up = high !== null && close > high.price;
        const down = low !== null && close < low.price;
        if (!up && !down) continue;
        const direction = up ? 'up' : 'down';
        const broken = (up ? high : low)!;
        // Within a trend only its own base turns it: a minor swing giving way does not.
        const turns = trend !== null && trend !== direction;
        if (turns && base && (up ? close <= base.price : close >= base.price)) {
            if (up) high = null;
            else low = null;
            continue;
        }
        events.push({ kind: turns ? 'change' : 'break', direction, time, level: turns && base ? base.price : broken.price, levelTime: turns && base ? base.time : broken.time });
        trend = direction;
        base = (up ? low : high) ?? base;
        if (up) high = null;
        else low = null;
    }

    const last: Partial<Record<Swing['kind'], number>> = {};
    const labelled = alternating(points).map(({ kind, time, price }) => {
        const before = last[kind];
        last[kind] = price;
        const label = before === undefined ? null : price === before ? (kind === 'high' ? 'EH' : 'EL') : kind === 'high' ? (price > before ? 'HH' : 'LH') : price > before ? 'HL' : 'LL';
        return { kind, time, price, label } as Structure['swings'][number];
    });
    return { trend, swings: labelled, events, invalidation: trend && base ? { kind: base.kind, time: base.time, price: base.price } : null };
}
