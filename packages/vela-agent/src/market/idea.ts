import type { OHLCV } from '@luxalgo/vela';
import { ema } from './measure';

export interface BaseRate {
    /** Starts that reached the target or the stop within the horizon. */
    cases: number;
    /** The share of them that reached the target first. */
    hit: number;
}

/**
 * How often a trade with these distances reached its target before its stop, started at every
 * past bar. It says what the distances alone are worth on this market, before any analysis. A bar
 * that spans both counts as a loss. With `trend`, only starts with the averages on the trade's side.
 */
export function baseRate(bars: readonly OHLCV[], trade: { long: boolean; stop: number; target: number; horizon: number; trend?: boolean }): BaseRate {
    const closes = bars.map((b) => b.close);
    const [fast, slow] = [ema(closes, 20), ema(closes, 50)];
    let hit = 0;
    let cases = 0;
    const s = trade.long ? 1 : -1;
    for (let i = 50; i < bars.length - 1; i += 1) {
        if (trade.trend && (fast[i]! - slow[i]!) * s <= 0) continue;
        const entry = closes[i]!;
        for (let j = i + 1; j < Math.min(bars.length, i + 1 + trade.horizon); j += 1) {
            const b = bars[j]!;
            const lost = trade.long ? b.low <= entry - trade.stop : b.high >= entry + trade.stop;
            const won = trade.long ? b.high >= entry + trade.target : b.low <= entry - trade.target;
            if (!lost && !won) continue;
            cases += 1;
            if (!lost) hit += 1;
            break;
        }
    }
    return { cases, hit: cases ? hit / cases : NaN };
}
