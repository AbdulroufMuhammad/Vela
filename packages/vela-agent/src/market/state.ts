// What kind of market is on the chart. The regime decides how the analyst works, so it is
// measured here by fixed rules rather than left to the model's impression of the candles.
import type { OHLCV } from '@luxalgo/vela';
import { adx, atrSeries, median, regression, swings } from './measure';

export type Regime = 'trend_up' | 'trend_down' | 'range' | 'volatile' | 'transition' | 'mixed';

export interface MarketState {
    regime: Regime;
    volatility: 'low' | 'normal' | 'high';
    /** Bars the regime was measured over. */
    window: number;
    /** The rise of the best-fit line over the window, in average true ranges (negative = fall). */
    moveAtr: number;
    /** How much of the movement that line explains, 0 to 1. */
    fit: number;
    /** The same rise over the last 30 bars alone. */
    recentMoveAtr: number;
    adx: number | null;
    atr: number;
    atrPercent: number;
    /** The latest average true range against its median over the loaded bars (1 = usual). */
    atrRatio: number;
    /** The last two swing highs and lows: `higher`, `lower` or `equal`; `null` with too few. */
    highs: 'higher' | 'lower' | 'equal' | null;
    lows: 'higher' | 'lower' | 'equal' | null;
    /** Volume over the last 20 bars against the window's average; `null` without volume. */
    volumeRatio: number | null;
    /** Where the last close sits between the window's low (0) and high (1). */
    rangePosition: number;
}

/** The fewest bars a state can be measured on. */
export const MIN_BARS = 40;
const WINDOW = 100;
const RECENT = 30;

export function marketState(bars: readonly OHLCV[]): MarketState | null {
    if (bars.length < MIN_BARS) return null;
    const win = bars.slice(-WINDOW);
    const last = win[win.length - 1]!;
    const atrs = atrSeries(bars).filter(Number.isFinite);
    const atr = atrs[atrs.length - 1]!;
    const usual = median(atrs);
    if (!(usual > 0)) return null; // one price on every bar: nothing to measure

    // Measured against the window's own usual range, so one wild bar does not shrink the move.
    const scale = median(atrs.slice(-win.length));
    const closes = win.map((b) => b.close);
    const line = regression(closes);
    const recent = regression(closes.slice(-RECENT));
    const moveAtr = line.rise / scale;
    const recentMoveAtr = recent.rise / scale;
    const atrRatio = atr / usual;
    const volatility = atrRatio >= 1.6 ? 'high' : atrRatio <= 0.65 ? 'low' : 'normal';

    const turns = swings(win);
    const step = (kind: 'high' | 'low'): 'higher' | 'lower' | 'equal' | null => {
        const [a, b] = turns.filter((s) => s.kind === kind).slice(-2);
        if (!a || !b) return null;
        const d = (b.price - a.price) / scale;
        return Math.abs(d) < 0.25 ? 'equal' : d > 0 ? 'higher' : 'lower';
    };

    const high = Math.max(...win.map((b) => b.high));
    const low = Math.min(...win.map((b) => b.low));
    const vols = win.map((b) => b.volume ?? 0);
    const mean = (v: readonly number[]): number => v.reduce((a, x) => a + x, 0) / v.length;
    const volume = mean(vols);

    return {
        regime: regimeOf(moveAtr, line.r2, recentMoveAtr, recent.r2, volatility === 'high'),
        volatility,
        window: win.length,
        moveAtr,
        fit: line.r2,
        recentMoveAtr,
        adx: adx(win)?.adx ?? null,
        atr,
        atrPercent: (atr / last.close) * 100,
        atrRatio,
        highs: step('high'),
        lows: step('low'),
        volumeRatio: volume > 0 ? mean(vols.slice(-20)) / volume : null,
        rangePosition: high > low ? (last.close - low) / (high - low) : 0.5,
    };
}

function regimeOf(move: number, fit: number, recentMove: number, recentFit: number, wild: boolean): Regime {
    const trending = Math.abs(move) >= 4 && fit >= 0.5;
    if (trending) {
        const against = Math.sign(recentMove) !== Math.sign(move) && Math.abs(recentMove) >= 3 && recentFit >= 0.5;
        return against ? 'transition' : move > 0 ? 'trend_up' : 'trend_down';
    }
    if (wild) return 'volatile';
    return Math.abs(move) < 3 || fit < 0.25 ? 'range' : 'mixed';
}

/** How to analyze each kind of market: what to reach for, and what misleads there. */
export const APPROACH: Readonly<Record<Regime, { use: string; avoid: string }>> = {
    trend_up: {
        use: 'Trend line or parallel channel on the swing lows, a Fibonacci retracement of the last up leg for pullback entries, a moving average for the trend, broken resistance as new support.',
        avoid: 'Calling a top because an oscillator is overbought: it stays overbought in a trend.',
    },
    trend_down: {
        use: 'Trend line or parallel channel on the swing highs, a Fibonacci retracement of the last down leg for bounces to sell, a moving average for the trend, broken support as new resistance.',
        avoid: 'Calling a bottom because an oscillator is oversold: it stays oversold in a trend.',
    },
    range: {
        use: 'A box or horizontal levels at the edges with their touches, an oscillator at the edges, volume at the edges, the middle as a no-trade area.',
        avoid: 'Trend tools and moving average crosses: they whipsaw inside a range.',
    },
    volatile: {
        use: 'Few, wide zones rather than exact lines, average true range for distances, Bollinger or Keltner bands, the extremes of the spike.',
        avoid: 'Tight stops and precise entries. Saying there is no clean setup is a good answer here.',
    },
    transition: {
        use: 'The swing point whose break confirms the turn, the broken trend line, momentum divergence, both scenarios with the price that decides between them.',
        avoid: 'Trading the old trend without a sign that it resumed.',
    },
    mixed: {
        use: 'The nearest strong levels on both sides and the price that would settle the direction.',
        avoid: 'A high confidence: the measurements do not agree with each other.',
    },
};
