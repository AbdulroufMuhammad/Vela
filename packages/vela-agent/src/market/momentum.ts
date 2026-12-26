import type { OHLCV } from '@luxalgo/vela';
import { pivots, usualAtr } from './measure';

/** Wilder's relative strength index; `NaN` until `length` changes are in. */
export function rsi(bars: readonly OHLCV[], length = 14): number[] {
    const out = new Array<number>(bars.length).fill(NaN);
    let gain = 0;
    let loss = 0;
    for (let i = 1; i < bars.length; i += 1) {
        const d = bars[i]!.close - bars[i - 1]!.close;
        const [g, l] = [Math.max(d, 0), Math.max(-d, 0)];
        if (i <= length) {
            gain += g / length;
            loss += l / length;
        } else {
            gain = (gain * (length - 1) + g) / length;
            loss = (loss * (length - 1) + l) / length;
        }
        if (i >= length) out[i] = gain + loss === 0 ? 50 : (100 * gain) / (gain + loss);
    }
    return out;
}

export interface Divergence {
    /** `regular` warns that the move tires; `hidden` that the pullback is over. */
    kind: 'regular' | 'hidden';
    side: 'bullish' | 'bearish';
    from: { time: number; price: number; rsi: number };
    to: { time: number; price: number; rsi: number };
    /** Bars since the second point was confirmed. */
    age: number;
}

/**
 * Two swings on which price and RSI disagree, newest first. The two must see each other: no swing
 * between them goes past the nearer price of the pair, while smaller ones are looked over.
 */
export function divergences(bars: readonly OHLCV[], strength = 3): Divergence[] {
    const values = rsi(bars);
    const enough = usualAtr(bars) * 0.3;
    const out: Divergence[] = [];
    for (const kind of ['high', 'low'] as const) {
        const s = kind === 'high' ? 1 : -1;
        const points = pivots(bars, strength).filter((p) => p.kind === kind && Number.isFinite(values[p.index]));
        points.forEach((b, i) => {
            let between = -Infinity;
            for (let k = i - 1; k >= 0 && b.index - points[k]!.index <= 60 && between < b.price * s; k -= 1) {
                const a = points[k]!;
                const seen = between < Math.min(a.price * s, b.price * s);
                between = Math.max(between, a.price * s);
                const dp = (b.price - a.price) * s;
                const dr = (values[b.index]! - values[a.index]!) * s;
                if (!seen || Math.abs(dp) < enough || Math.abs(dr) < 3 || dp > 0 === dr > 0) continue;
                out.push({
                    kind: dp > 0 ? 'regular' : 'hidden',
                    side: kind === 'high' ? 'bearish' : 'bullish',
                    from: { time: a.time, price: a.price, rsi: values[a.index]! },
                    to: { time: b.time, price: b.price, rsi: values[b.index]! },
                    age: bars.length - 1 - b.index - strength,
                });
                break;
            }
        });
    }
    return out.sort((x, y) => y.to.time - x.to.time);
}
