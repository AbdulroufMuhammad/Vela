import type { OHLCV } from '../../../core/model/ohlcv';
import type { BarRange, SymbolInfo } from '../../../core/ports/MarketDataFeed';
import type { DataProvider, ProviderInfo, SymbolDescriptor } from '../../../core/ports/DataProvider';
import type { Unsubscribe } from '../../../core/util/types';
import { DataUnavailableError } from '../../../core/data-unavailable';
import { CreditGate, type CreditGateClock } from './CreditGate';
import { inSpotWeekend, usMarketHours } from './market-hours';
import { timeframeToMs } from '../../timeframe';

export interface TwelveDataOptions {
    /** Your API key. Anyone can read a key in a page: in a page others open, use `baseUrl`. */
    apiKey?: string;
    /** Where requests go: Twelve Data itself, or an address of yours that adds the key and passes them on. */
    baseUrl?: string;
    /** What your plan allows. The default is the free plan's. */
    creditsPerMinute?: number;
    /** How often the forming candle is asked for, in ms. Each time costs a credit. */
    refreshMs?: number;
    /** For tests. */
    clock?: CreditGateClock;
}

const API = 'https://api.twelvedata.com';
/** Vela's timeframes as Twelve Data's intervals; it serves no other. */
const INTERVALS: Record<string, string> = {
    '1': '1min', '5': '5min', '15': '15min', '30': '30min', '45': '45min',
    '60': '1h', '120': '2h', '240': '4h', '480': '8h', D: '1day', W: '1week', M: '1month',
};
const TIMEFRAMES = Object.keys(INTERVALS);
/** The other spellings Vela accepts. `1m` is a minute and `1M` a month. */
const ALIASES: Record<string, string> = {
    '1m': '1', '5m': '5', '15m': '15', '30m': '30', '45m': '45', '1h': '60', '2h': '120', '4h': '240', '8h': '480',
    '1H': '60', '2H': '120', '4H': '240', '8H': '480', d: 'D', '1d': 'D', '1D': 'D', w: 'W', '1w': 'W', '1W': 'W', '1M': 'M', '1mo': 'M',
};
/** A request costs one credit whatever its size, so each asks for the most there is to get. */
const PER_REQUEST = 5_000;
const DEFAULT_LIMIT = 500;
/** Candles before and after hours come in no longer interval than this. */
const EXTENDED_UP_TO_MIN = 30;
const MAX_RETRIES = 2;
/** What a live refresh asks for: the forming candle and any that closed since the last one. */
const REFRESH_BARS = 30;
/** Credits the live refresh leaves for what someone is waiting for. */
const RESERVED = 3;
const TICK_MS = 15_000;
const DAY_MS = 86_400_000;
/** The last trades of a session arrive after its close. */
const AFTER_CLOSE_MS = 5 * 60_000;

const NEW_YORK = 'America/New_York';
/** The exchanges listed, by market code. The rest (over the counter, other countries) needs a paid plan or is rarely charted. */
const LISTS = [
    'commodities',
    'forex_pairs',
    ...['XNGS', 'XNMS', 'XNCM', 'XNYS', 'XASE'].map((m) => `stocks?mic_code=${m}`),
    ...['ARCX', 'XNMS', 'BATS'].map((m) => `etfs?mic_code=${m}`),
];
const STOCK_TYPES: ReadonlySet<string> = new Set(['Common Stock', 'American Depositary Receipt', 'Depositary Receipt', 'REIT', 'Limited Partnership', 'Trust']);

type Kind = 'stock' | 'etf' | 'forex' | 'commodity';
interface Listed extends SymbolDescriptor {
    type: Kind;
    mic?: string;
}

/** One row of any of the lists. */
interface Row {
    symbol: string;
    name?: string;
    type?: string;
    exchange?: string;
    mic_code?: string;
    currency_group?: string;
    currency_base?: string;
    currency_quote?: string;
}

interface Series {
    at: number;
    bars: OHLCV[];
    /** It reaches back to the first candle there is. */
    whole: boolean;
}

function listed(list: string, r: Row): Listed | null {
    const ticker = r.symbol;
    if (list === 'commodities') return { ticker, description: `${r.name ?? ticker}${ticker.includes('/') ? ` / ${ticker.split('/')[1]}` : ''}`, type: 'commodity' };
    if (list === 'forex_pairs') return r.currency_group === 'Exotic-Cross' ? null : { ticker, description: `${r.currency_base} / ${r.currency_quote}`, type: 'forex' };
    const type = list.startsWith('etfs') ? 'etf' : 'stock';
    if (type === 'stock' && !STOCK_TYPES.has(r.type ?? '')) return null;
    return { ticker, description: r.name ?? ticker, type, prefix: r.exchange, mic: r.mic_code };
}

/** When the newest candle held opened. */
const newestTime = (s: Series | undefined): number | undefined => s?.bars[s.bars.length - 1]?.time;

/** A time as the API writes it, in UTC. */
const stamp = (ms: number): string => new Date(ms).toISOString().slice(0, 19);

function toBar(v: Record<string, string>): OHLCV | null {
    // `2026-12-24 14:30:00`, or `2026-12-24` for a day and longer: 00:00 UTC of the trading day.
    const time = Date.parse(`${v.datetime!.replace(' ', 'T')}${v.datetime!.length > 10 ? 'Z' : ''}`);
    const bar: OHLCV = { time, open: Number(v.open), high: Number(v.high), low: Number(v.low), close: Number(v.close) };
    if (v.volume !== undefined) bar.volume = Number(v.volume);
    return [bar.time, bar.open, bar.high, bar.low, bar.close].every(Number.isFinite) ? bar : null;
}

/**
 * US stocks and ETFs, currency pairs and metals from Twelve Data, which needs an API key (there
 * is a free one). Built around a small budget, as the free plan has 8 credits a minute and 800 a
 * day: a request asks for as many candles as one credit gives, an answer is reused while it is
 * fresh, requests past the budget wait their turn, and the forming candle is refreshed every two
 * minutes, only while the page is visible and the market is open.
 */
export class TwelveDataProvider implements DataProvider {
    private readonly base: string;
    private readonly refreshMs: number;
    private readonly clock: Pick<CreditGateClock, 'now'>;
    private readonly gate: CreditGate;
    private readonly series = new Map<string, Series>();
    private readonly inflight = new Map<string, Promise<Series>>();
    private catalog: Promise<Map<string, Listed>> | null = null;

    constructor(private readonly options: TwelveDataOptions = {}) {
        this.base = (options.baseUrl ?? API).replace(/\/$/, '');
        this.refreshMs = options.refreshMs ?? 120_000;
        this.clock = options.clock ?? { now: () => Date.now() };
        this.gate = new CreditGate(options.creditsPerMinute ?? 8, options.clock);
    }

    info(): ProviderInfo {
        return {
            name: 'twelvedata',
            displayName: 'Twelve Data',
            requiresApiKey: true,
            supportedTimeframes: TIMEFRAMES,
            capabilities: { enumerate: true, stream: true, symbolInfo: true },
        };
    }

    async listSymbols(): Promise<SymbolDescriptor[]> {
        return [...(await this.symbols()).values()].map(({ mic: _, ...d }) => d);
    }

    async getSymbolInfo(ticker: string): Promise<SymbolInfo | undefined> {
        const s = await this.find(ticker);
        if (!s) return undefined;
        const [base, quote] = s.ticker.split('/');
        const mintick = s.type === 'forex' ? (quote === 'JPY' ? 0.001 : 0.00001) : base === 'XAG' ? 0.001 : 0.01;
        const us = s.type === 'stock' || s.type === 'etf';
        return {
            ticker: s.ticker,
            tickerid: `${s.prefix ?? 'TWELVEDATA'}:${s.ticker}`,
            prefix: s.prefix ?? 'TWELVEDATA',
            description: s.description,
            type: s.type,
            basecurrency: us ? '' : base,
            currency: quote ?? 'USD',
            mintick,
            pricescale: Math.round(1 / mintick),
            ...(us ? { timezone: NEW_YORK, session: '0930-1600', session_extended: '0400-2000' } : { timezone: 'Etc/UTC', session: '24x7', volume: false }),
            timeframes: { finest: '1', default: 'D', list: TIMEFRAMES },
        };
    }

    async getCalendar(ticker: string, range: { from: number; to: number; session?: string }): Promise<ReadonlyArray<readonly [number, number]>> {
        const type = (await this.find(ticker))?.type;
        // Only asked for a symbol with sessions, and those are the US exchanges'.
        return type === 'stock' || type === 'etf' ? usMarketHours(range.from, range.to, range.session === 'extended') : [];
    }

    async getBars(ticker: string, timeframe: string, range: BarRange): Promise<OHLCV[]> {
        const tf = ALIASES[timeframe] ?? timeframe;
        if (!INTERVALS[tf]) throw new DataUnavailableError({ reason: 'timeframe', symbol: ticker, timeframe, finest: '1', default: 'D' });
        const symbol = await this.request(ticker, tf, range.session);
        const wanted = range.limit ?? (range.from === undefined ? DEFAULT_LIMIT : Infinity);
        const held = this.series.get(symbol);
        const bars =
            range.to !== undefined && range.to < (newestTime(held) ?? this.clock.now() - 60_000)
                ? await this.older(symbol, tf, range.to, range.from, wanted, held)
                : (await this.recent(symbol, tf, range.from, wanted)).bars;
        const within = bars.filter((b) => (range.from === undefined || b.time >= range.from) && (range.to === undefined || b.time <= range.to));
        return (range.limit === undefined ? within : within.slice(-range.limit)).map((b) => ({ ...b }));
    }

    subscribe(ticker: string, timeframe: string, onBar: (bar: OHLCV) => void, opts?: { session?: string }): Unsubscribe {
        const tf = ALIASES[timeframe] ?? timeframe;
        if (!INTERVALS[tf]) return () => {};
        let last = this.clock.now(); // the history has just been loaded
        let busy = false;
        let stopped = false;
        const refresh = async (): Promise<void> => {
            if (busy || this.clock.now() - last < this.refreshMs || this.gate.free() <= RESERVED) return;
            if (typeof document !== 'undefined' && document.hidden) return;
            busy = true;
            try {
                const now = this.clock.now();
                const type = (await this.find(ticker))?.type;
                const since = now - AFTER_CLOSE_MS;
                const stock = type === 'stock' || type === 'etf';
                const quiet = stock ? usMarketHours(since, now, opts?.session === 'extended').length === 0 : inSpotWeekend(since, now);
                if (stopped || quiet) return;
                last = now;
                const symbol = await this.request(ticker, tf, opts?.session);
                const { bars } = await this.page(symbol, tf, REFRESH_BARS);
                const held = this.series.get(symbol);
                const from = newestTime(held);
                if (held && bars[0] && bars[0].time <= from!) {
                    const first = bars[0].time;
                    this.series.set(symbol, { ...held, at: now, bars: [...held.bars.filter((b) => b.time < first), ...bars] });
                }
                if (stopped) return;
                for (const bar of from === undefined ? bars.slice(-1) : bars.filter((b) => b.time >= from)) onBar({ ...bar });
            } catch (e) {
                console.warn(`[vela] Twelve Data: no live update for ${ticker} — ${e instanceof Error ? e.message : String(e)}`);
            } finally {
                busy = false;
            }
        };
        const timer = setInterval(() => void refresh(), Math.min(TICK_MS, this.refreshMs));
        return () => {
            stopped = true;
            clearInterval(timer);
        };
    }

    // ── Candles ──────────────────────────────────────────────────────────

    /** The part of a request that names the series; also the key its answer is kept by. */
    private async request(ticker: string, tf: string, session?: string): Promise<string> {
        const s = await this.find(ticker);
        const extended = session === 'extended' && s?.mic !== undefined && Number(tf) <= EXTENDED_UP_TO_MIN;
        const params = new URLSearchParams({ symbol: s?.ticker ?? ticker.trim(), interval: INTERVALS[tf]!, timezone: 'UTC' });
        if (s?.mic) params.set('mic_code', s.mic);
        if (extended) params.set('prepost', 'true');
        return params.toString();
    }

    /** The newest candles, from what is held when that is fresh and reaches back far enough. */
    private recent(symbol: string, tf: string, from: number | undefined, limit: number): Promise<Series> {
        const held = this.series.get(symbol);
        const enough = held && (held.whole || held.bars.length >= limit || (from !== undefined && (held.bars[0]?.time ?? Infinity) <= from));
        if (enough && this.clock.now() - held.at < this.refreshMs / 2) return Promise.resolve(held);
        const key = `${symbol}|${Math.max(limit, PER_REQUEST)}|${from ?? ''}`;
        let flight = this.inflight.get(key);
        if (!flight) {
            flight = this.fetchRecent(symbol, tf, from, limit).finally(() => this.inflight.delete(key));
            this.inflight.set(key, flight);
        }
        return flight;
    }

    private async fetchRecent(symbol: string, tf: string, from: number | undefined, limit: number): Promise<Series> {
        const page = await this.page(symbol, tf, PER_REQUEST);
        let bars = page.bars;
        let whole = page.last;
        if (!whole && bars.length < limit && (from === undefined || page.oldest > from)) {
            const head = await this.older(symbol, tf, page.oldest - 1, from, limit - bars.length);
            whole = head.length === 0;
            bars = [...head, ...bars];
        }
        const series = { at: this.clock.now(), bars, whole };
        this.series.set(symbol, series);
        return series;
    }

    /** Up to `limit` candles that end at `to`, or those since `from` when that is less. */
    private async older(symbol: string, tf: string, to: number, from: number | undefined, limit: number, held?: Series): Promise<OHLCV[]> {
        if (held?.bars[0]) {
            const kept = held.bars.filter((b) => b.time <= to);
            if (held.whole || kept.length >= limit || (from !== undefined && held.bars[0].time <= from)) return kept;
        }
        let out: OHLCV[] = [];
        let end = to;
        do {
            const { bars, last, oldest } = await this.page(symbol, tf, PER_REQUEST, end);
            out = [...bars.filter((b) => b.time <= end), ...out];
            if (last || oldest > end || (from !== undefined && oldest <= from)) break;
            end = oldest - 1;
        } while (out.length < limit);
        return out;
    }

    /**
     * One request: the newest `count` candles up to `end`, ascending. `oldest` is where the next
     * request goes on, `last` that there is nothing older.
     */
    private async page(symbol: string, tf: string, count: number, end?: number): Promise<{ bars: OHLCV[]; oldest: number; last: boolean }> {
        const intraday = /^\d+$/.test(tf);
        // From a day up, the API leaves out the end date itself.
        const until = end === undefined ? '' : `&end_date=${stamp(end + (intraday ? 0 : DAY_MS))}`;
        const answer = (await this.paid(`time_series?${symbol}&outputsize=${count}${until}`)) as { values?: Array<Record<string, string>> } | null;
        const all = (answer?.values ?? []).map(toBar).filter((b): b is OHLCV => b !== null);
        all.sort((a, b) => a.time - b.time);
        const spot = new URLSearchParams(symbol).get('symbol')!.includes('/');
        const bars = all.filter((b, i) => {
            if (i > 0 && b.time === all[i - 1]!.time) return false;
            if (!spot || tf === 'W' || tf === 'M') return true;
            // Quotes nobody trades at fill the weekend: they would read as swings and levels.
            return intraday ? !inSpotWeekend(b.time, b.time + timeframeToMs(tf)) : ![0, 6].includes(new Date(b.time).getUTCDay());
        });
        return { bars, oldest: all[0]?.time ?? 0, last: all.length < count };
    }

    /** A request that costs a credit; `null` when there is no data for it. */
    private async paid(path: string): Promise<unknown> {
        const key = this.options.apiKey ? `&apikey=${encodeURIComponent(this.options.apiKey)}` : '';
        for (let tries = 0; ; tries += 1) {
            await this.gate.spend();
            const res = await fetch(`${this.base}/${path}${key}`);
            const answer = (await res.json().catch(() => ({}))) as { status?: string; code?: number; message?: string };
            if (res.ok && answer.status !== 'error') return answer;
            const code = answer.code ?? res.status;
            const message = answer.message ?? `status ${res.status}`;
            if (code === 404 || /no data is available/i.test(message)) return null;
            if (code !== 429 || /for the day/i.test(message) || tries === MAX_RETRIES) throw new Error(message);
            this.gate.pauseFor(60_000 - (this.clock.now() % 60_000) + 1_000); // counted by the clock's minute
        }
    }

    // ── Symbols ──────────────────────────────────────────────────────────

    private async find(ticker: string): Promise<Listed | undefined> {
        return (await this.symbols().catch(() => undefined))?.get(ticker.trim().toUpperCase());
    }

    private symbols(): Promise<Map<string, Listed>> {
        this.catalog ??= this.fetchSymbols().catch((e: unknown) => {
            this.catalog = null; // ask again next time
            throw e;
        });
        return this.catalog;
    }

    /** The lists are open to everyone: sent without the key, they cost nothing. */
    private async fetchSymbols(): Promise<Map<string, Listed>> {
        const lists = await Promise.all(
            LISTS.map(async (path) => {
                try {
                    const res = await fetch(`${this.base}/${path}`);
                    return ((await res.json()) as { data?: Row[] }).data ?? [];
                } catch {
                    return []; // the others still serve their markets
                }
            }),
        );
        const out = new Map<string, Listed>();
        lists.forEach((rows, i) => {
            for (const r of rows) {
                const s = listed(LISTS[i]!, r);
                if (s && !out.has(s.ticker.toUpperCase())) out.set(s.ticker.toUpperCase(), s);
            }
        });
        if (out.size === 0) throw new Error('Twelve Data did not answer.');
        return out;
    }
}
