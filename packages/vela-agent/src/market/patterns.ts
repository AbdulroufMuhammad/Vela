// Shapes a chart analyst looks for, each found by its definition, with the points to draw it on.
import type { OHLCV } from '@luxalgo/vela';
import { alternating, pivots, regression, usualAtr, type Pivot } from './measure';

export interface CandlePattern {
    name: string;
    side: 'bullish' | 'bearish' | 'neutral';
    time: number;
}

/** Candle patterns on the last `count` of these bars. Pass closed bars only: a forming one can still change. */
export function candlePatterns(bars: readonly OHLCV[], count = 6): CandlePattern[] {
    const atr = usualAtr(bars);
    const out: CandlePattern[] = [];
    for (let i = Math.max(1, bars.length - count); i < bars.length; i += 1) {
        const b = bars[i]!;
        const p = bars[i - 1]!;
        const size = b.high - b.low;
        const body = Math.abs(b.close - b.open);
        const up = b.close > b.open;
        const add = (name: string, side: CandlePattern['side']): void => void out.push({ name, side, time: b.time });
        if (b.high < p.high && b.low > p.low) add('inside bar', 'neutral');
        if (size < atr * 0.8) continue;
        const upper = b.high - Math.max(b.open, b.close);
        const lower = Math.min(b.open, b.close) - b.low;
        const engulfs = body > Math.abs(p.close - p.open) && Math.max(b.open, b.close) >= Math.max(p.open, p.close) && Math.min(b.open, b.close) <= Math.min(p.open, p.close);
        if (engulfs && p.close !== p.open && p.close > p.open !== up && body > atr * 0.5) add('engulfing', up ? 'bullish' : 'bearish');
        if (lower >= size * 0.6 && body <= size * 0.3) add('rejection of lower prices (long lower wick)', 'bullish');
        else if (upper >= size * 0.6 && body <= size * 0.3) add('rejection of higher prices (long upper wick)', 'bearish');
        else if (body >= size * 0.85 && size > atr * 1.5) add('strong full-body candle', up ? 'bullish' : 'bearish');
    }
    return out;
}

export interface ChartPattern {
    name: string;
    side: 'bullish' | 'bearish' | 'neutral';
    /** `forming` until a close leaves the pattern; `confirmed` when it left the pattern's way. */
    status: 'forming' | 'confirmed';
    /** The swings it is made of, in order. */
    points: Array<{ time: number; price: number }>;
    /** The price whose break decides it. For sloped sides, the side's price at the last bar. */
    trigger: { up?: number; down?: number };
    /** The usual measured target, when the pattern has a direction. */
    target?: number;
}

/** The patterns the latest swings form now. Older, finished ones are left out. */
export function chartPatterns(bars: readonly OHLCV[], strength = 3): ChartPattern[] {
    const atr = usualAtr(bars);
    const last = bars.length - 1;
    const turns = alternating(pivots(bars, strength));
    if (turns.length < 4 || !(atr > 0)) return [];
    return [...reversals(bars, turns, atr), ...boundaries(bars, turns, atr, last)];
}

const point = ({ time, price }: Pivot): { time: number; price: number } => ({ time, price });

function reversals(bars: readonly OHLCV[], turns: readonly Pivot[], atr: number): ChartPattern[] {
    const out: ChartPattern[] = [];
    /** Reads the same shape at tops (`s` = 1) and, upside down, at bottoms (`s` = -1). */
    const judge = (name: string, s: 1 | -1, used: Pivot[], neck: number, head: number): void => {
        const tail = bars.slice(used[used.length - 1]!.index + 1);
        // Gone past the head: the pattern failed. Already at its target: it is history.
        const target = neck - (head - neck);
        if (tail.some((b) => (s > 0 ? b.close > head : b.close < head)) || tail.some((b) => (s > 0 ? b.low <= target : b.high >= target))) return;
        const broke = tail.some((b) => (s > 0 ? b.close < neck : b.close > neck));
        out.push({ name, side: s > 0 ? 'bearish' : 'bullish', status: broke ? 'confirmed' : 'forming', points: used.map(point), trigger: s > 0 ? { down: neck } : { up: neck }, target });
    };
    // The latest extreme may be the last or the last but one swing, when the neckline was touched since.
    for (const end of [turns.length - 1, turns.length - 2]) {
        const e = turns[end];
        if (!e) continue;
        const s = e.kind === 'high' ? 1 : -1;
        const [l, n1, h, n2] = [turns[end - 4], turns[end - 3], turns[end - 2], turns[end - 1]];
        if (!h || !n2) continue;
        // Turning needs something to turn: a move into the pattern of at least its own height.
        if (l && n1) {
            const neck = s > 0 ? Math.min(n1.price, n2.price) : Math.max(n1.price, n2.price);
            const height = (h.price - neck) * s;
            const over = Math.min((h.price - l.price) * s, (h.price - e.price) * s);
            if (height >= atr * 3 && over >= height * 0.2 && Math.abs(l.price - e.price) <= height * 0.3 && Math.abs(n1.price - n2.price) <= height * 0.35) {
                judge(s > 0 ? 'head and shoulders' : 'inverse head and shoulders', s, [l, n1, h, n2, e], neck, h.price);
                continue;
            }
        }
        const height = (Math.min(h.price * s, e.price * s) - n2.price * s) as number;
        const came = n1 ? (h.price - n1.price) * s : 0;
        if (height >= atr * 2.5 && Math.abs(h.price - e.price) <= Math.min(height * 0.15, atr) && came >= height) {
            judge(s > 0 ? 'double top' : 'double bottom', s, [h, n2, e], n2.price, s > 0 ? Math.max(h.price, e.price) : Math.min(h.price, e.price));
        }
    }
    return out.slice(0, 1);
}

/** Triangles, wedges, channels and ranges: the lines through the last three highs and lows. */
function boundaries(bars: readonly OHLCV[], turns: readonly Pivot[], atr: number, last: number): ChartPattern[] {
    const highs = turns.filter((t) => t.kind === 'high').slice(-3);
    const lows = turns.filter((t) => t.kind === 'low').slice(-3);
    if (highs.length < 3 || lows.length < 3) return [];
    const line = (p: readonly Pivot[]): ((i: number) => number) => {
        const [a, , c] = p as [Pivot, Pivot, Pivot];
        const slope = (c.price - a.price) / (c.index - a.index);
        return (i) => a.price + slope * (i - a.index);
    };
    const [top, bottom] = [line(highs), line(lows)];
    const start = Math.min(highs[0]!.index, lows[0]!.index);
    const [open, now] = [top(start) - bottom(start), top(last) - bottom(last)];
    // The middle swing must lie on the line too: any two points make one.
    const fits = Math.abs(highs[1]!.price - top(highs[1]!.index)) <= atr * 0.8 && Math.abs(lows[1]!.price - bottom(lows[1]!.index)) <= atr * 0.8;
    // Closes across the lines before the end say price did not respect them.
    const respected = bars.slice(start, last - 2).every((b, i) => b.close <= top(start + i) + atr * 0.6 && b.close >= bottom(start + i) - atr * 0.6);
    if (!fits || !respected || open < atr * 2 || now <= 0) return [];
    const span = last - start;
    const flat = open * 0.2;
    const [rise, lift] = [top(last) - top(start), bottom(last) - bottom(start)];
    const dir = (v: number): -1 | 0 | 1 => (Math.abs(v) <= flat ? 0 : v > 0 ? 1 : -1);
    const [t, b] = [dir(rise), dir(lift)];
    const narrows = now < open * 0.75;
    const lead = regression(bars.slice(Math.max(0, start - span), start + 1).map((x) => x.close)).rise;
    const before: ChartPattern['side'] = Math.abs(lead) < open ? 'neutral' : lead > 0 ? 'bullish' : 'bearish';
    const [name, side]: [string, ChartPattern['side']] | [] = narrows
        ? t === 0 && b === 1 ? ['ascending triangle', 'bullish']
        : t === -1 && b === 0 ? ['descending triangle', 'bearish']
        : t === 1 && b === 1 ? ['rising wedge', 'bearish']
        : t === -1 && b === -1 ? ['falling wedge', 'bullish']
        : ['symmetrical triangle', before]
        : now > open * 1.33 ? ['broadening range', 'neutral']
        : t === 0 && b === 0 ? ['horizontal range', 'neutral']
        : t === 1 && b === 1 ? ['rising channel', before === 'bearish' ? 'bearish' : 'neutral']
        : t === -1 && b === -1 ? ['falling channel', before === 'bullish' ? 'bullish' : 'neutral']
        : [];
    if (!name) return [];
    const close = bars[last]!.close;
    const out = close > top(last) + atr * 0.2 ? 1 : close < bottom(last) - atr * 0.2 ? -1 : 0;
    return [
        {
            name,
            side: out === 0 ? side! : out > 0 ? 'bullish' : 'bearish',
            status: out === 0 ? 'forming' : 'confirmed',
            points: [...highs, ...lows].map(point),
            trigger: { up: top(last), down: bottom(last) },
            ...(out !== 0 ? { target: out > 0 ? top(last) + open : bottom(last) - open } : {}),
        },
    ];
}
