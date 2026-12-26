// The language strategies are written in: `close > highest(20)[1]`, `crossed_above(ema(20), ema(50))`,
// `lowest(5) - 0.5 * atr(14)`. A rule is worked out for every candle at once, and the value at a
// candle rests on that candle and earlier ones only: there is no way to write a look ahead.
import type { OHLCV } from '@luxalgo/vela';
import { adxSeries, atrSeries, ema, pivots } from '../market/measure';
import { rsi } from '../market/momentum';

/** One value per candle; NaN where it is not known yet. A condition is 1 or 0. */
export type Values = readonly number[];

export interface Rule {
    values: Values;
    /** For a plain comparison: its two sides, to tell how far it is from being true. */
    sides?: { left: Values; op: string; right: Values };
}

export class RuleError extends Error {}

const MAX_TEXT = 240;
const MAX_LENGTH = 500;

type Fn = { args: ReadonlyArray<'n' | 'x'>; run(bars: readonly OHLCV[], a: any[]): Values };

const map = (n: number, f: (i: number) => number): number[] => Array.from({ length: n }, (_, i) => f(i));
/** `f` over the last `n` candles up to each one. */
const rolling = (v: Values, n: number, f: (window: number[]) => number): number[] => map(v.length, (i) => (i + 1 < n ? NaN : f(v.slice(i + 1 - n, i + 1) as number[])));
const mean = (w: readonly number[]): number => w.reduce((a, x) => a + x, 0) / w.length;
const known = (v: Values, n: number): number[] => v.map((x, i) => (i + 1 < n ? NaN : x));

/** The last turning point that was confirmed by each candle. */
function swing(bars: readonly OHLCV[], kind: 'high' | 'low', strength: number): number[] {
    const out = new Array<number>(bars.length).fill(NaN);
    for (const p of pivots(bars, strength)) if (p.kind === kind) out[p.index + strength] = p.price;
    for (let i = 1; i < out.length; i += 1) if (Number.isNaN(out[i])) out[i] = out[i - 1]!;
    return out;
}

const crossed = (sign: number): Fn => ({ args: ['x', 'x'], run: (_b, [a, b]: Values[]) => map(a!.length, (i) => (i > 0 && (a![i]! - b![i]!) * sign > 0 && (a![i - 1]! - b![i - 1]!) * sign <= 0 ? 1 : 0)) });
const pair = (f: (a: number, b: number) => number): Fn => ({ args: ['x', 'x'], run: (_b, [a, b]: Values[]) => a!.map((v, i) => f(v, b![i]!)) });

const SERIES: Readonly<Record<string, (b: OHLCV) => number>> = {
    open: (b) => b.open,
    high: (b) => b.high,
    low: (b) => b.low,
    close: (b) => b.close,
    volume: (b) => b.volume ?? NaN,
    hour: (b) => new Date(b.time).getUTCHours(),
    weekday: (b) => new Date(b.time).getUTCDay(),
};
const closes = (bars: readonly OHLCV[]): number[] => bars.map((b) => b.close);
const FUNCTIONS: Readonly<Record<string, Fn>> = {
    ema: { args: ['n'], run: (b, [n]) => known(ema(closes(b), n), n) },
    sma: { args: ['n'], run: (b, [n]) => rolling(closes(b), n, mean) },
    stdev: { args: ['n'], run: (b, [n]) => rolling(closes(b), n, (w) => { const m = mean(w); return Math.sqrt(mean(w.map((x) => (x - m) ** 2))); }) },
    rsi: { args: ['n'], run: (b, [n]) => rsi(b, n) },
    atr: { args: ['n'], run: (b, [n]) => atrSeries(b, n) },
    adx: { args: ['n'], run: (b, [n]) => adxSeries(b, n).map((v) => v?.adx ?? NaN) },
    highest: { args: ['n'], run: (b, [n]) => rolling(b.map((x) => x.high), n, (w) => Math.max(...w)) },
    lowest: { args: ['n'], run: (b, [n]) => rolling(b.map((x) => x.low), n, (w) => Math.min(...w)) },
    volume_avg: { args: ['n'], run: (b, [n]) => rolling(b.map((x) => x.volume ?? NaN), n, mean) },
    // Where the average candle stands among those of the last n: 0 the quietest, 100 the wildest.
    atr_rank: { args: ['n'], run: (b, [n]) => rolling(atrSeries(b), n, (w) => (w.some(Number.isNaN) ? NaN : (100 * w.filter((x) => x < w[n - 1]!).length) / (n - 1))) },
    swing_high: { args: ['n'], run: (b, [n]) => swing(b, 'high', n) },
    swing_low: { args: ['n'], run: (b, [n]) => swing(b, 'low', n) },
    crossed_above: crossed(1),
    crossed_below: crossed(-1),
    any: { args: ['x', 'n'], run: (_b, [x, n]) => map(x.length, (i) => (x.slice(Math.max(0, i + 1 - n), i + 1).some((v: number) => v > 0) ? 1 : 0)) },
    min: pair(Math.min),
    max: pair(Math.max),
    abs: { args: ['x'], run: (_b, [x]) => x.map(Math.abs) },
};

/** For the model: everything a rule can use. */
export const LANGUAGE =
    'Values: open, high, low, close, volume, hour and weekday (UTC, 0 = Sunday), numbers. `x[1]` is x one candle earlier. ' +
    'ema(n), sma(n), stdev(n) of closes; rsi(n), atr(n), adx(n); highest(n) of highs and lowest(n) of lows over the last n candles, this one included, so a breakout is close > highest(20)[1]; ' +
    'swing_high(k), swing_low(k): the last confirmed turning point with k candles on each side; volume_avg(n); atr_rank(n): 0 the quietest to 100 the wildest of n candles; ' +
    'crossed_above(a, b), crossed_below(a, b); any(condition, n): true on one of the last n candles; min(a, b), max(a, b), abs(a). Operators: + - * / < > <= >= and or, parentheses.';

const TOKEN = /\s*(?:(\d+(?:\.\d+)?)|([a-z_]+)|(<=|>=|[-+*/<>()[\],]))/iy;

/** Works rules out over one set of candles. What two rules share is computed once. */
export class RuleBook {
    private readonly done = new Map<string, Rule>();

    constructor(readonly bars: readonly OHLCV[]) {}

    read(text: string): Rule {
        const key = text.replace(/\s+/g, ' ').trim();
        let rule = this.done.get(key);
        if (!rule) this.done.set(key, (rule = this.parse(key)));
        return rule;
    }

    private parse(text: string): Rule {
        if (text.length > MAX_TEXT) throw new RuleError(`"${text.slice(0, 40)}…" is too long. Split it into several conditions.`);
        const tokens: string[] = [];
        TOKEN.lastIndex = 0;
        for (let at = 0; at < text.length; at = TOKEN.lastIndex) {
            const m = TOKEN.exec(text);
            if (!m) throw new RuleError(`"${text}": "${text.slice(at, at + 12)}" is not understood.`);
            tokens.push((m[1] ?? m[2] ?? m[3])!.toLowerCase());
        }
        const n = this.bars.length;
        let i = 0;
        const fail = (why: string): never => {
            throw new RuleError(`"${text}": ${why}.`);
        };
        const eat = (t: string): boolean => tokens[i] === t && Boolean((i += 1));
        const need = (t: string): void => void (eat(t) || fail(`expected "${t}"${tokens[i] ? ` before "${tokens[i]}"` : ' at the end'}`));
        const zip = (a: Values, b: Values, f: (x: number, y: number) => number): Values => a.map((x, k) => f(x, b[k]!));
        const whole = (most: number, least: number): number => {
            const v = Number(tokens[i]);
            if (!Number.isInteger(v) || v < least || v > most) fail(`"${tokens[i] ?? ''}" must be a whole number from ${least} to ${most}`);
            i += 1;
            return v;
        };

        const either = (): Rule => chain(both, 'or', (a, b) => (a > 0 || b > 0 ? 1 : 0));
        const both = (): Rule => chain(compared, 'and', (a, b) => (a > 0 && b > 0 ? 1 : 0));
        const chain = (next: () => Rule, word: string, f: (a: number, b: number) => number): Rule => {
            let left = next();
            while (eat(word)) left = { values: zip(left.values, next().values, f) };
            return left;
        };
        const compared = (): Rule => {
            const left = sum();
            const op = tokens[i];
            if (op !== '<' && op !== '>' && op !== '<=' && op !== '>=') return { values: left };
            i += 1;
            const right = sum();
            const sign = op[0] === '>' ? 1 : -1;
            const equal = op.length === 2;
            return { values: zip(left, right, (a, b) => ((a - b) * sign > 0 || (equal && a === b) ? 1 : 0)), sides: { left, op, right } };
        };
        const sum = (): Values => {
            let left = product();
            for (;;) {
                if (eat('+')) left = zip(left, product(), (a, b) => a + b);
                else if (eat('-')) left = zip(left, product(), (a, b) => a - b);
                else return left;
            }
        };
        const product = (): Values => {
            let left = shifted();
            for (;;) {
                if (eat('*')) left = zip(left, shifted(), (a, b) => a * b);
                else if (eat('/')) left = zip(left, shifted(), (a, b) => (b === 0 ? NaN : a / b));
                else return left;
            }
        };
        const shifted = (): Values => {
            let v = single();
            while (eat('[')) {
                const by = whole(MAX_LENGTH, 0);
                need(']');
                const from = v;
                v = map(n, (k) => (k < by ? NaN : from[k - by]!));
            }
            return v;
        };
        const single = (): Values => {
            if (eat('-')) return shifted().map((x) => -x);
            if (eat('(')) {
                const v = either().values;
                need(')');
                return v;
            }
            const t = tokens[i];
            if (t === undefined) return fail('it ends too early');
            i += 1;
            if (/^\d/.test(t)) return new Array<number>(n).fill(Number(t));
            if (Object.prototype.hasOwnProperty.call(SERIES, t)) return this.bars.map(SERIES[t]!);
            const fn = Object.prototype.hasOwnProperty.call(FUNCTIONS, t) ? FUNCTIONS[t]! : fail(`there is no "${t}"`);
            need('(');
            const args = fn.args.map((kind, k) => {
                if (k) need(',');
                return kind === 'n' ? whole(MAX_LENGTH, 1) : either().values;
            });
            need(')');
            return fn.run(this.bars, args);
        };

        const out = either();
        if (i < tokens.length) fail(`"${tokens[i]}" is out of place`);
        return out;
    }
}
