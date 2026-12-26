// A strategy on the market's own past. Signals are read when a candle closes and acted on from the
// next one; one trade at a time; costs are taken off. The past is split by the kind of market
// each signal came in, because a strategy is only worth using in the kind it was good in.
import type { OHLCV } from '@luxalgo/vela';
import { marketState, type Regime } from '../market/state';
import { playOut, type Played, type Plan } from '../market/trade';
import { RuleBook, RuleError } from './rules';

export interface Strategy {
    name: string;
    direction: 'long' | 'short';
    /** All of them must hold when a candle closes. */
    when: string[];
    /** A price to wait for. Without it, the next candle's open. */
    entry?: string;
    stop: string;
    /** A price, or in its place a multiple of the risk. */
    target?: string;
    target_r?: number;
    /** Candles it waits for the entry, and candles the trade may last. */
    wait?: number;
    hold?: number;
}

export interface Trade {
    signal: number;
    exit: number;
    regime: Regime | null;
    /** After costs, in multiples of the risk. */
    r: number;
    /** The distances, in average candles, for comparing with any other moment. */
    risk: number;
    reward: number;
}

export interface Setup {
    state: 'waiting for the entry' | 'in the trade' | 'enter at the next open';
    signal: number;
    plan: Plan;
}

export interface Backtest {
    trades: Trade[];
    neverEntered: number;
    /** What the strategy has open at the last candle. */
    open: Setup | null;
}

const WAIT = 10;
const HOLD = 50;
/** The candles a kind of market is measured on: enough for what is usual, and the same at each moment. */
const SEEN = 400;

/** Candles with everything worked out on them kept, for running many strategies over. */
export class Past {
    readonly book: RuleBook;
    private readonly regimes = new Map<number, Regime | null>();

    constructor(readonly bars: readonly OHLCV[]) {
        this.book = new RuleBook(bars);
    }

    /** The kind of market as it was measured at a candle's close. */
    regime(i: number): Regime | null {
        let r = this.regimes.get(i);
        if (r === undefined) this.regimes.set(i, (r = marketState(this.bars.slice(Math.max(0, i + 1 - SEEN), i + 1))?.regime ?? null));
        return r;
    }
}

/** Refuses a strategy that cannot be run, in words that say what to change. */
export function check(s: Strategy, past: Past): void {
    if ((s.target === undefined) === (s.target_r === undefined)) throw new RuleError('Give either target, a price, or target_r, a multiple of the risk.');
    for (const text of [...s.when, s.stop, s.entry ?? '0', s.target ?? '0']) past.book.read(text);
}

/** `cost`: what entering and leaving costs together, as a share of the price. */
export function backtest(s: Strategy, past: Past, cost: number): Backtest {
    check(s, past);
    const { bars, book } = past;
    const conditions = s.when.map((w) => book.read(w).values);
    const at = (text: string | undefined, i: number): number => (text === undefined ? NaN : book.read(text).values[i]!);
    const atr = book.read('atr(14)').values;
    const long = s.direction === 'long' ? 1 : -1;
    const out: Backtest = { trades: [], neverEntered: 0, open: null };
    for (let i = 0; i < bars.length; i += 1) {
        if (!conditions.every((c) => c[i]! > 0)) continue;
        const last = i === bars.length - 1;
        const entry = s.entry === undefined ? (last ? bars[i]!.close : bars[i + 1]!.open) : at(s.entry, i);
        const stop = at(s.stop, i);
        const target = s.target_r === undefined ? at(s.target, i) : entry + s.target_r * (entry - stop);
        // A gap can put the next open beyond the stop or the target: there is no trade to take then.
        if (!((entry - stop) * long > 0 && (target - entry) * long > 0)) continue;
        const plan: Plan = { direction: s.direction, entry, stop, target };
        const atMarket = s.entry === undefined;
        const done: Played = playOut(plan, bars, i + 1, { price: bars[i]!.close, atMarket, wait: s.wait ?? WAIT, hold: s.hold ?? HOLD });
        if (!('index' in done)) {
            out.open = { state: done.state === 'running' && !last ? 'in the trade' : atMarket ? 'enter at the next open' : 'waiting for the entry', signal: i, plan };
            break;
        }
        if (done.state === 'missed') out.neverEntered += 1;
        else {
            const risk = Math.abs(entry - stop);
            out.trades.push({ signal: i, exit: done.index, regime: past.regime(i), r: done.r - (cost * entry) / risk, risk: risk / atr[i]!, reward: Math.abs(target - entry) / atr[i]! });
        }
        i = Math.max(i, done.index - 1); // the candle it ended on may signal again at its close
    }
    return out;
}

export interface Tally {
    trades: number;
    won: number;
    /** The average result, and how far it may be off by chance (one standard error). */
    mean: number;
    error: number;
}

export function tally(trades: ReadonlyArray<{ r: number }>): Tally {
    const n = trades.length;
    const mean = n ? trades.reduce((a, t) => a + t.r, 0) / n : NaN;
    const error = n > 1 ? Math.sqrt(trades.reduce((a, t) => a + (t.r - mean) ** 2, 0) / (n - 1) / n) : Infinity;
    return { trades: n, won: trades.filter((t) => t.r > 0).length, mean, error };
}

/** What the strategy's usual distances earned from any moment: the part of its result that is the market's, not its own. */
export function anyMoment(trades: readonly Trade[], direction: Strategy['direction'], past: Past, cost: number, hold = HOLD, regime?: Regime | null, until = past.bars.length - 1): Tally {
    const middle = (v: number[]): number => v.sort((a, b) => a - b)[v.length >> 1]!;
    if (trades.length === 0) return tally([]);
    const risk = middle(trades.map((t) => t.risk));
    const reward = middle(trades.map((t) => t.reward));
    const s = direction === 'long' ? 1 : -1;
    const atr = past.book.read('atr(14)').values;
    const out: Array<{ r: number }> = [];
    for (let i = 50; i < until; i += 5) {
        if (regime !== undefined && past.regime(i) !== regime) continue;
        const entry = past.bars[i + 1]!.open;
        const width = atr[i]!;
        const done = playOut({ direction, entry, stop: entry - s * risk * width, target: entry + s * reward * width }, past.bars, i + 1, { price: entry, atMarket: true, wait: 0, hold });
        if ('r' in done && done.index <= until) out.push({ r: done.r - (cost * entry) / (risk * width) });
    }
    return tally(out);
}

export type Verdict = 'strong' | 'some support' | 'no edge' | 'loses' | 'too few trades';

const ENOUGH = 15;

/**
 * What the results are worth, given how many strategies were tried: the best of many looks good by
 * luck alone. `strong` clears the bar that luck would reach; `some support` is better than
 * nothing and than any moment, in both halves of the past.
 */
export function verdict(trades: readonly Trade[], base: () => Tally, tried: number): Verdict {
    const all = tally(trades);
    if (all.trades < ENOUGH) return 'too few trades';
    if (all.mean <= 0) return all.mean < -all.error ? 'loses' : 'no edge';
    const half = trades.length >> 1;
    const steady = tally(trades.slice(0, half)).mean > 0 && tally(trades.slice(half)).mean > 0;
    if (!steady || all.mean <= all.error) return 'no edge';
    const usual = base();
    if (usual.trades && all.mean <= usual.mean) return 'no edge';
    const luck = Math.max(1.64, Math.sqrt(2 * Math.log(Math.max(1, tried))));
    return all.mean > luck * all.error ? 'strong' : 'some support';
}

export interface Judged {
    verdict: Verdict;
    /** The trades it rests on. `false`: too few came in this kind of market, so all of them. */
    inKind: boolean;
    on: Trade[];
}

/** What a strategy was worth at the close of candle `at`, from the trades that had ended by then. */
export function judge(s: Strategy, trades: readonly Trade[], past: Past, cost: number, tried: number, at = past.bars.length - 1): Judged {
    const known = trades.filter((t) => t.exit <= at);
    const regime = past.regime(at);
    const here = known.filter((t) => t.regime === regime);
    const inKind = verdict(here, () => anyMoment(here, s.direction, past, cost, s.hold, regime, at), tried);
    if (inKind !== 'too few trades') return { verdict: inKind, inKind: true, on: here };
    const all = verdict(known, () => anyMoment(known, s.direction, past, cost, s.hold, undefined, at), tried);
    // Good in other kinds of market is a hint at most, and none when the few trades in this one lost.
    const lost = here.length > 0 && tally(here).mean <= 0;
    const weaker = all === 'strong' || all === 'some support' ? (lost ? 'no edge' : 'some support') : all;
    return { verdict: weaker, inKind: false, on: known };
}

/**
 * The test of the picking itself: the trades that these strategies gave at moments when, by what
 * was known then, they were picked. Each result came after its pick.
 */
export function pickedThen(list: readonly Strategy[], past: Past, cost: number): Trade[] {
    return list.flatMap((s) => {
        const { trades } = backtest(s, past, cost);
        return trades.filter((t) => ['strong', 'some support'].includes(judge(s, trades, past, cost, list.length, t.signal).verdict));
    });
}

/** Which conditions hold at the last candle, and how far the others are from it. */
export function standing(s: Strategy, past: Past): Array<{ condition: string; holds: boolean; now?: [number, number] }> {
    const i = past.bars.length - 1;
    return s.when.map((condition) => {
        const { values, sides } = past.book.read(condition);
        return { condition, holds: values[i]! > 0, ...(sides ? { now: [sides.left[i]!, sides.right[i]!] as [number, number] } : {}) };
    });
}
