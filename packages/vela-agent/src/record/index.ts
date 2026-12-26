// The analyst's track record: every call it makes, kept with the price it was made at, and what
// the market did next. Calls are scored when someone looks, from the candles since, so nothing has
// to run in between.
import { timeframeToMs, type OHLCV, type Vela } from '@luxalgo/vela';
import { atrSeries } from '../market/measure';
import type { Conclusion } from '../tools';
import { HORIZON, score, settled, type Call } from './score';

export { HORIZON, likely, MOVE_ATR, score, settled, stats, strategyOf, type Call, type Direction, type IdeaResult, type Result, type Stats } from './score';

/** Where calls are kept. */
export interface CallStore {
    /** All of them; of those with one id, the last saved. */
    load(): Promise<Call[]>;
    save(call: Call): void;
}

/** Fine enough to tell what came first, and few enough to load at once. */
const SCORED_ON = ['240', '60', '15', '5', '1'];
const FEW = 12;
const MOST_CANDLES = 50_000;
/** A stock trades 6.5 hours of 24, on 5 days of 7 less the holidays: its candles take this many times longer to come. */
const SLOWEST = 7;
/** Longer than a weekend with a holiday. */
const AT_REST_MS = 4 * 86_400_000;
/** A market is not asked for again sooner than this. */
const REST_MS = 60_000;

export function scoringTimeframe(timeframe: string): string {
    return SCORED_ON.find((s) => timeframeToMs(s) * FEW <= timeframeToMs(timeframe)) ?? '1';
}

/** What time it is on a chart: in a replay, the end of the last candle shown. */
function clock(chart: Vela | null): number {
    const replay = chart?.replay.state;
    return replay?.active ? (replay.cursorTime ?? 0) + timeframeToMs(chart!.market.timeframe ?? '') : Date.now();
}

export class TrackRecord {
    private readonly kept = new Map<string, Call>();
    private readonly asked = new Map<string, number>();
    private readonly heard = new Set<() => void>();
    private busy: Promise<void> = Promise.resolve();
    private made = 0;
    /** Whether prices are being looked up. */
    checking = false;
    /** Markets whose candles could not be had at the last update. */
    readonly missing = new Set<string>();

    constructor(private readonly host: { chart(): Vela | null; store: CallStore }) {}

    /** Keep a conclusion about what the chart shows now. A second one on the same candle corrects the first. */
    add(conclusion: Conclusion, by: string): Call | null {
        const chart = this.host.chart();
        const found = chart?.data.resolve(chart.market.symbol ?? '');
        const timeframe = String(chart?.market.timeframe ?? '').toUpperCase();
        const bars = chart?.bars({ limit: 200 }) ?? [];
        const last = bars[bars.length - 1];
        const atr = atrSeries(bars)[bars.length - 1];
        // Fixed candles have no "next", and a market without movement no measure of it.
        if (!chart || !found || chart.market.offline || !last || !atr) return null;
        const replay = chart.replay.state.active;
        const symbol = `${found.provider}:${found.ticker}`;
        const same = [...this.kept.values()].find((c) => c.symbol === symbol && c.timeframe === timeframe && c.bar === last.time && c.by === by && !c.replay === !replay);
        const at = clock(chart);
        const call: Call = {
            ...conclusion,
            id: same?.id ?? `${Date.now().toString(36)}-${(this.made += 1)}${Math.random().toString(36).slice(2, 6)}`,
            at,
            symbol,
            timeframe,
            bar: last.time,
            price: last.close,
            atr,
            by,
            ...(replay ? { replay } : {}),
        };
        this.keep(call);
        return call;
    }

    /** The calls, newest first. During a replay, only those made by then, with what was known by then. */
    calls(): Call[] {
        const now = clock(this.host.chart());
        return [...this.kept.values()]
            .filter((c) => c.at <= now)
            .sort((a, b) => b.at - a.at)
            .map((c) => ({ ...c, result: asOf(c, now) }));
    }

    /** Read the store again and score what is open, of one market or of all. Never rejects. */
    update(symbol?: string): Promise<void> {
        return (this.busy = this.busy.then(async () => {
            try {
                for (const c of await this.host.store.load()) if (newer(c, this.kept.get(c.id))) this.kept.set(c.id, c);
                this.checking = true;
                this.tell();
                await this.scoreOpen(symbol);
            } catch (err) {
                console.warn('[vela-agent] The track record could not be updated.', err);
            }
            this.checking = false;
            this.tell();
        }));
    }

    /** Hear of every change. Returns the way to stop. */
    listen(fn: () => void): () => void {
        this.heard.add(fn);
        return () => void this.heard.delete(fn);
    }

    /** Take the chart to where a call was made. */
    async show(call: Call): Promise<void> {
        const span = 60 * timeframeToMs(call.timeframe);
        await this.host.chart()?.setMarket({ symbol: call.symbol, timeframe: call.timeframe, visibleRange: { from: call.at - span, to: call.at + span } });
    }

    private async scoreOpen(symbol?: string): Promise<void> {
        const chart = this.host.chart();
        if (!chart) return;
        const now = clock(chart);
        const groups = new Map<string, Call[]>();
        for (const c of this.kept.values()) {
            const open = !c.result || !settled(c.result.direction) || !settled(c.result.idea);
            if (!open || c.at >= now || (symbol && c.symbol !== symbol)) continue;
            const key = `${c.symbol} ${c.timeframe}`;
            groups.set(key, [...(groups.get(key) ?? []), c]);
        }
        if (groups.size) await chart.data.ready();
        for (const [key, calls] of groups) {
            const from = Math.min(...calls.map((c) => c.at));
            const last = this.asked.get(key);
            if (last !== undefined && now >= last && now - last < REST_MS && calls.every((c) => c.result)) continue;
            // An idea has the horizon to be entered, and again to end.
            const over = Math.max(...calls.map((c) => c.at)) + 2 * HORIZON * SLOWEST * timeframeToMs(calls[0]!.timeframe);
            const got = await this.candles(chart, calls[0]!, from, Math.min(now, over));
            if (!got) {
                this.missing.add(calls[0]!.symbol);
                continue;
            }
            this.missing.delete(calls[0]!.symbol);
            this.asked.set(key, now);
            for (const c of calls) {
                // It may have been corrected while its candles were on the way.
                if (this.kept.get(c.id) === c) this.keep({ ...c, result: { ...score(c, got.bars, got.timeframe), ...final(c.result) } }, c);
            }
        }
    }

    /** The closed candles between two times, as fine as the market offers; null when it offers none. */
    private async candles(chart: Vela, { symbol, timeframe }: Call, from: number, to: number): Promise<{ bars: OHLCV[]; timeframe: string } | null> {
        const found = chart.data.resolve(symbol);
        const provider = found ? chart.data.providerInstance(found.provider) : undefined;
        if (!found || !provider) return null;
        for (const tf of [scoringTimeframe(timeframe), timeframe]) {
            const size = timeframeToMs(tf);
            // Reaches back before the call: an empty answer then means a refusal, not a market at rest.
            const range = { from: from - AT_REST_MS - size, to, limit: MOST_CANDLES };
            const bars = await provider.getBars(found.ticker, tf, range).catch(() => []);
            if (bars.length) return { bars: bars.filter((b) => b.time + size <= to), timeframe: tf };
        }
        return null;
    }

    private keep(call: Call, before?: Call): void {
        this.kept.set(call.id, call);
        // What is still open is worked out again next time: only what settles is worth writing down.
        if (!before || known(call) > known(before)) this.host.store.save(call);
        this.tell();
    }

    private tell(): void {
        for (const fn of this.heard) fn();
    }
}

/** The parts of a result that will not change any more. */
function final(r: Call['result']): Call['result'] {
    return { ...(r?.direction && settled(r.direction) ? { direction: r.direction } : {}), ...(r?.idea && settled(r.idea) ? { idea: r.idea } : {}) };
}

/** How much of a call is settled. */
const known = ({ result: r }: Call): number => [r?.direction, r?.idea].filter((part) => part && settled(part)).length;

/** Whether the store knows more of a call than this page: another page made, corrected or scored it. */
const newer = (stored: Call, mine: Call | undefined): boolean => !mine || stored.at > mine.at || (stored.at === mine.at && known(stored) > known(mine));

/** A call's result as it was at a time. */
function asOf({ result }: Call, now: number): Call['result'] {
    if (!result) return undefined;
    const { direction, idea } = result;
    return {
        ...(direction ? { direction: 'at' in direction && direction.at > now ? { state: 'open' } : direction } : {}),
        ...(idea ? { idea: 'at' in idea && idea.at > now ? { state: 'waiting' } : idea } : {}),
    };
}
