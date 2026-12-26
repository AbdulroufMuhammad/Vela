// Plain measurements over candles. Everything here is a pure function of the bars it is given,
// so an analysis can be repeated and a replay cannot leak a bar it has not revealed.
import type { OHLCV } from '@luxalgo/vela';

/** Wilder's average true range, one value per bar; `NaN` until `length` bars are in. */
export function atrSeries(bars: readonly OHLCV[], length = 14): number[] {
    const out = new Array<number>(bars.length).fill(NaN);
    let sum = 0;
    for (let i = 0; i < bars.length; i += 1) {
        const tr = trueRange(bars, i);
        if (i < length) {
            sum += tr;
            if (i === length - 1) out[i] = sum / length;
        } else out[i] = (out[i - 1]! * (length - 1) + tr) / length;
    }
    return out;
}

function trueRange(bars: readonly OHLCV[], i: number): number {
    const b = bars[i]!;
    const prev = bars[i - 1];
    return prev ? Math.max(b.high - b.low, Math.abs(b.high - prev.close), Math.abs(b.low - prev.close)) : b.high - b.low;
}

export interface Adx {
    adx: number;
    plus: number;
    minus: number;
}

/** Wilder's ADX with its two directional lines, at every bar; `null` until enough bars are in. */
export function adxSeries(bars: readonly OHLCV[], length = 14): Array<Adx | null> {
    const out = new Array<Adx | null>(bars.length).fill(null);
    let tr = 0;
    let up = 0;
    let down = 0;
    let value = 0;
    for (let i = 1; i < bars.length; i += 1) {
        const b = bars[i]!;
        const p = bars[i - 1]!;
        const rise = b.high - p.high;
        const fall = p.low - b.low;
        const dmUp = rise > fall && rise > 0 ? rise : 0;
        const dmDown = fall > rise && fall > 0 ? fall : 0;
        const keep = i <= length ? 1 : 1 - 1 / length;
        tr = tr * keep + trueRange(bars, i);
        up = up * keep + dmUp;
        down = down * keep + dmDown;
        if (i < length) continue;
        const plus = tr > 0 ? (100 * up) / tr : 0;
        const minus = tr > 0 ? (100 * down) / tr : 0;
        const dx = plus + minus > 0 ? (100 * Math.abs(plus - minus)) / (plus + minus) : 0;
        const n = i - length + 1;
        value = n <= length ? value + (dx - value) / n : (value * (length - 1) + dx) / length;
        if (i >= length * 2) out[i] = { adx: value, plus, minus };
    }
    return out;
}

export const adx = (bars: readonly OHLCV[], length = 14): Adx | null => adxSeries(bars, length)[bars.length - 1] ?? null;

/** The least-squares line through `values`: its total rise and how much of the movement it explains. */
export function regression(values: readonly number[]): { rise: number; r2: number } {
    const n = values.length;
    if (n < 2) return { rise: 0, r2: 0 };
    const mx = (n - 1) / 2;
    const my = values.reduce((a, v) => a + v, 0) / n;
    let sxy = 0;
    let sxx = 0;
    let syy = 0;
    values.forEach((v, i) => {
        sxy += (i - mx) * (v - my);
        sxx += (i - mx) ** 2;
        syy += (v - my) ** 2;
    });
    return { rise: (sxy / sxx) * (n - 1), r2: syy > 0 ? (sxy * sxy) / (sxx * syy) : 0 };
}

export interface Swing {
    kind: 'high' | 'low';
    time: number;
    price: number;
}

/** A turning point with the bar it sits on. It is known `strength` bars after that bar. */
export interface Pivot extends Swing {
    index: number;
}

/** Every high (low) that no bar within `strength` bars on either side goes past, in order. */
export function pivots(bars: readonly OHLCV[], strength = 3): Pivot[] {
    const out: Pivot[] = [];
    for (let i = strength; i < bars.length - strength; i += 1) {
        const b = bars[i]!;
        let high = true;
        let low = true;
        for (let j = i - strength; j <= i + strength; j += 1) {
            if (j === i) continue;
            const o = bars[j]!;
            // An equal neighbor counts once: the first of the two is the pivot.
            if (o.high > b.high || (j < i && o.high === b.high)) high = false;
            if (o.low < b.low || (j < i && o.low === b.low)) low = false;
        }
        if (high) out.push({ kind: 'high', time: b.time, price: b.high, index: i });
        if (low) out.push({ kind: 'low', time: b.time, price: b.low, index: i });
    }
    return out;
}

/** The pivots with each run of one kind reduced to its extreme, so that highs and lows alternate. */
export function alternating(points: readonly Pivot[]): Pivot[] {
    const out: Pivot[] = [];
    for (const p of points) {
        const last = out[out.length - 1];
        if (last?.kind !== p.kind) out.push(p);
        else if (p.kind === 'high' ? p.price > last.price : p.price < last.price) out[out.length - 1] = p;
    }
    return out;
}

/** The confirmed swing highs and lows, alternating. The last `strength` bars never hold one. */
export function swings(bars: readonly OHLCV[], strength = 3): Swing[] {
    return alternating(pivots(bars, strength)).map(({ kind, time, price }) => ({ kind, time, price }));
}

export interface Level {
    price: number;
    /** Below the last close it is support, above it resistance. */
    role: 'support' | 'resistance';
    /** Turning points that landed on it. */
    touches: number;
    firstTouch: number;
    lastTouch: number;
    /** Distance from the last close, in average true ranges. */
    distanceAtr: number;
}

/** Prices where at least two turning points met, nearest to the last close first. */
export function levels(bars: readonly OHLCV[], strength = 3): Level[] {
    const last = bars[bars.length - 1];
    const atr = usualAtr(bars);
    if (!last || !(atr > 0)) return [];
    const points = swings(bars, strength).sort((a, b) => a.price - b.price);
    const out: Level[] = [];
    let group: Swing[] = [];
    const close = (): void => {
        if (group.length >= 2) {
            const price = median(group.map((s) => s.price));
            const times = group.map((s) => s.time);
            out.push({
                price,
                role: price <= last.close ? 'support' : 'resistance',
                touches: group.length,
                firstTouch: Math.min(...times),
                lastTouch: Math.max(...times),
                distanceAtr: Math.abs(price - last.close) / atr,
            });
        }
        group = [];
    };
    for (const p of points) {
        // Measured from the group's lowest point, so a dense ladder of swings cannot chain into one level.
        if (group.length && p.price - group[0]!.price > atr * 0.6) close();
        group.push(p);
    }
    close();
    return out.sort((a, b) => a.distanceAtr - b.distanceAtr);
}

/** The usual average true range over the bars: the unit every distance here is measured in. */
export function usualAtr(bars: readonly OHLCV[]): number {
    return median(atrSeries(bars).filter(Number.isFinite));
}

export function ema(values: readonly number[], length: number): number[] {
    const k = 2 / (length + 1);
    let at = values[0] ?? NaN;
    return values.map((v) => (at += (v - at) * k));
}

export function median(values: readonly number[]): number {
    if (values.length === 0) return NaN;
    const s = [...values].sort((a, b) => a - b);
    const m = s.length >> 1;
    return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
}
