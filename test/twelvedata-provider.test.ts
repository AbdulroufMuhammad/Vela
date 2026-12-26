import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TwelveDataProvider, type TwelveDataOptions } from '../src/data/providers/twelvedata';
import { CreditGate } from '../src/data/providers/twelvedata/CreditGate';
import { inSpotWeekend, usMarketHours } from '../src/data/providers/twelvedata/market-hours';

const HOUR = 3_600_000;
const NOW = Date.UTC(2026, 11, 23, 16, 10); // a Wednesday, 11:10 in New York
const iso = (ms: number): string => new Date(ms).toISOString();

/** Every hour up to 16:00, newest first, as the API answers. */
let oldest = 0;
let asked: URL[] = [];
let refuse: Array<{ code: number; message: string }> = [];

const LISTS: Record<string, object[]> = {
    '/commodities': [{ symbol: 'XAU/USD', name: 'Gold Spot' }],
    '/forex_pairs': [
        { symbol: 'EUR/USD', currency_group: 'Major', currency_base: 'Euro', currency_quote: 'US Dollar' },
        { symbol: 'USD/JPY', currency_group: 'Major', currency_base: 'US Dollar', currency_quote: 'Japanese Yen' },
        { symbol: 'AED/ARS', currency_group: 'Exotic-Cross', currency_base: 'UAE Dirham', currency_quote: 'Argentinian Peso' },
    ],
    '/stocks?XNGS': [{ symbol: 'AAPL', name: 'Apple Inc.', type: 'Common Stock', exchange: 'NASDAQ', mic_code: 'XNGS' }, { symbol: 'AAPLW', name: 'Apple Warrant', type: 'Warrant', exchange: 'NASDAQ', mic_code: 'XNGS' }],
    '/stocks?XNYS': [{ symbol: 'GOLD', name: 'Gold.com, Inc.', type: 'Common Stock', exchange: 'NYSE', mic_code: 'XNYS' }],
    '/etfs?ARCX': [{ symbol: 'SPY', name: 'S&P 500 ETF', exchange: 'NYSE', mic_code: 'ARCX' }],
};

function answer(url: URL): object {
    if (url.pathname !== '/time_series') return { data: LISTS[url.pathname + (url.searchParams.has('mic_code') ? `?${url.searchParams.get('mic_code')}` : '')] ?? [] };
    asked.push(url);
    const no = refuse.shift();
    if (no) return { ...no, status: 'error' };
    const q = url.searchParams;
    const daily = q.get('interval') === '1day';
    const step = daily ? 24 * HOUR : HOUR;
    const end = q.has('end_date') ? Date.parse(`${q.get('end_date')}Z`) : Date.now();
    const values: object[] = [];
    // A day's end date is itself left out, as the API does.
    for (let t = Math.floor((daily && q.has('end_date') ? end - 1 : end) / step) * step; t >= oldest && values.length < Number(q.get('outputsize')); t -= step) {
        values.push({ datetime: daily ? iso(t).slice(0, 10) : iso(t).slice(0, 19).replace('T', ' '), open: '10', high: '12', low: '9', close: String(t / HOUR), ...(q.get('symbol')!.includes('/') ? {} : { volume: '7' }) });
    }
    return values.length ? { values, status: 'ok' } : { code: 404, message: 'Data not found', status: 'error' };
}

beforeEach(() => {
    vi.useFakeTimers({ now: NOW });
    oldest = NOW - 20_000 * HOUR;
    asked = [];
    refuse = [];
    vi.stubGlobal('fetch', (url: string) => {
        const body = answer(new URL(url)) as { code?: number };
        return Promise.resolve({ ok: !body.code, status: body.code ?? 200, json: () => Promise.resolve(body) });
    });
});
afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
});

const provider = (o: TwelveDataOptions = {}): TwelveDataProvider => new TwelveDataProvider({ apiKey: 'k', ...o });

describe('candles', () => {
    it('come ascending, timed in UTC, with volume only where there is some', async () => {
        const bars = await provider().getBars('AAPL', '1h', { limit: 3 });
        expect(bars.map((b) => iso(b.time))).toEqual(['2026-12-23T14:00:00.000Z', '2026-12-23T15:00:00.000Z', '2026-12-23T16:00:00.000Z']);
        expect(bars[0]).toMatchObject({ open: 10, high: 12, low: 9, volume: 7 });
        const [day] = await provider().getBars('EUR/USD', 'D', { limit: 1 });
        expect(iso(day!.time)).toBe('2026-12-23T00:00:00.000Z');
        expect(day).not.toHaveProperty('volume');
    });

    it('name the exchange, so that a ticker listed in many places is the right one', async () => {
        await provider().getBars('gold', '60', { limit: 1 });
        const q = asked[0]!.searchParams;
        expect([q.get('symbol'), q.get('mic_code'), q.get('interval'), q.get('timezone'), q.get('apikey')]).toEqual(['GOLD', 'XNYS', '1h', 'UTC', 'k']);
    });

    it('page past the most one request gives, without a hole or a repeat', async () => {
        const bars = await provider().getBars('AAPL', '60', { limit: 7_000 });
        expect(bars).toHaveLength(7_000);
        expect(bars.every((b, i) => i === 0 || b.time - bars[i - 1]!.time === HOUR)).toBe(true);
        expect(asked).toHaveLength(2);
    });

    it('answer an older window that includes its end, and nothing before the first candle', async () => {
        const p = provider();
        const to = Date.UTC(2026, 11, 1);
        expect((await p.getBars('AAPL', 'D', { to, limit: 2 })).map((b) => iso(b.time).slice(0, 10))).toEqual(['2026-11-30', '2026-12-01']);
        expect(await p.getBars('AAPL', 'D', { to: oldest - 100 * HOUR, limit: 2 })).toEqual([]);
    });

    it('refuse a timeframe that is not served instead of answering nothing', async () => {
        await expect(provider().getBars('AAPL', '3', {})).rejects.toMatchObject({ name: 'DataUnavailableError', default: 'D' });
        await expect(provider().getBars('AAPL', '30S', {})).rejects.toMatchObject({ name: 'DataUnavailableError' });
    });

    it('leave out the weekend of currencies and metals, also where it fills whole requests', async () => {
        const p = provider();
        vi.setSystemTime(Date.UTC(2026, 11, 21, 3)); // Monday, 03:00
        const hours = (await p.getBars('XAU/USD', '60', { limit: 8 })).map((b) => iso(b.time).slice(5, 13));
        expect(hours).toEqual(['12-18T20', '12-18T21', '12-20T22', '12-20T23', '12-21T00', '12-21T01', '12-21T02', '12-21T03']);
        expect((await p.getBars('EUR/USD', 'D', { limit: 2 })).map((b) => iso(b.time).slice(0, 10))).toEqual(['2026-12-18', '2026-12-21']);
        const long = await p.getBars('EUR/USD', '60', { limit: 9_000 });
        expect(long).toHaveLength(9_000);
        expect(long.every((b, i) => i === 0 || [HOUR, 49 * HOUR].includes(b.time - long[i - 1]!.time) || [48 * HOUR, 50 * HOUR].includes(b.time - long[i - 1]!.time))).toBe(true);
    });

    it('ask for extended hours only where they exist', async () => {
        const p = provider();
        await p.getBars('AAPL', '5', { session: 'extended' });
        await p.getBars('AAPL', '60', { session: 'extended' });
        await p.getBars('EUR/USD', '5', { session: 'extended' });
        expect(asked.map((u) => u.searchParams.get('prepost'))).toEqual(['true', null, null]);
    });
});

describe('the budget', () => {
    it('reuses a fresh answer, whatever part of it is asked for', async () => {
        const p = provider();
        await Promise.all([p.getBars('AAPL', '60', { limit: 500 }), p.getBars('AAPL', '60', { limit: 500 })]);
        await p.getBars('AAPL', '60', { limit: 300 });
        await p.getBars('AAPL', '60', { from: NOW - 100 * HOUR });
        await p.getBars('AAPL', '60', { to: NOW - 200 * HOUR, limit: 100 });
        expect(asked).toHaveLength(1);
        vi.advanceTimersByTime(3 * 60_000);
        await p.getBars('AAPL', '60', { limit: 300 });
        expect(asked).toHaveLength(2);
    });

    it('asks no further back than the start of the range, however many it may bring', async () => {
        const p = provider();
        const range = { from: NOW - 100 * HOUR, limit: 50_000 };
        expect(await p.getBars('AAPL', '60', range)).toHaveLength(100);
        await p.getBars('AAPL', '60', range);
        expect(asked).toHaveLength(1);
        expect(await p.getBars('AAPL', '60', { from: NOW - 8_000 * HOUR })).toHaveLength(8_000);
        expect(asked).toHaveLength(3);
    });

    it('hands out no changeable copy of what it keeps', async () => {
        const p = provider();
        (await p.getBars('AAPL', '60', { limit: 1 }))[0]!.close = -1;
        expect((await p.getBars('AAPL', '60', { limit: 1 }))[0]!.close).not.toBe(-1);
    });

    it('never spends more than the plan allows in any minute', async () => {
        let t = 0;
        const gate = new CreditGate(8, { now: () => t, delay: (ms) => ((t += ms), Promise.resolve()) });
        const at: number[] = [];
        for (let i = 0; i < 20; i += 1) void gate.spend().then(() => at.push(t));
        await gate.spend();
        expect(at).toHaveLength(20);
        for (const from of at) expect(at.filter((x) => x >= from && x < from + 60_000).length).toBeLessThanOrEqual(8);
        expect(t).toBe(120_000);
    });

    it('waits for the next minute when the credits are gone, and tells of any other refusal', async () => {
        const p = provider();
        vi.setSystemTime(NOW + 50_000); // ten seconds before the minute ends
        refuse = [{ code: 429, message: 'You have run out of API credits for the current minute.' }];
        const bars = p.getBars('AAPL', '60', { limit: 1 });
        await vi.advanceTimersByTimeAsync(9_000);
        expect(asked).toHaveLength(1);
        await vi.advanceTimersByTimeAsync(3_000);
        expect(await bars).toHaveLength(1);
        for (const no of [{ code: 429, message: 'You have run out of API credits for the day.' }, { code: 401, message: '**apikey** parameter is incorrect' }]) {
            refuse = [no];
            await expect(p.getBars('GOLD', '60', { limit: 1 })).rejects.toThrow(no.message);
        }
    });
});

describe('live', () => {
    const live = async (symbol: string, now = NOW): Promise<{ p: TwelveDataProvider; seen: number[]; stop: () => void }> => {
        vi.setSystemTime(now);
        const p = provider();
        await p.getBars(symbol, '60', { limit: 10 });
        asked = [];
        const seen: number[] = [];
        return { p, seen, stop: p.subscribe(symbol, '60', (b) => seen.push(b.time)) };
    };

    it('refreshes every two minutes, brings every candle since, and stops', async () => {
        const { seen, stop } = await live('AAPL');
        await vi.advanceTimersByTimeAsync(119_000);
        expect(asked).toHaveLength(0);
        await vi.advanceTimersByTimeAsync(2_000);
        expect(seen.map(iso)).toEqual(['2026-12-23T16:00:00.000Z']);
        await vi.advanceTimersByTimeAsync(50 * 60_000);
        expect([...new Set(seen)].map(iso)).toEqual(['2026-12-23T16:00:00.000Z', '2026-12-23T17:00:00.000Z']);
        const n = asked.length;
        expect(n).toBeLessThanOrEqual(26);
        stop();
        await vi.advanceTimersByTimeAsync(10 * 60_000);
        expect(asked).toHaveLength(n);
    });

    it('spends nothing on a closed stock market, a hidden page or the last credits', async () => {
        const saturday = Date.UTC(2026, 11, 26, 16);
        const stock = await live('AAPL', saturday);
        await vi.advanceTimersByTimeAsync(10 * 60_000);
        expect(asked).toHaveLength(0);
        stock.stop();
        const weekend = await live('EUR/USD', saturday);
        await vi.advanceTimersByTimeAsync(10 * 60_000);
        expect(asked).toHaveLength(0);
        weekend.stop();
        const pair = await live('EUR/USD');
        vi.stubGlobal('document', { hidden: true });
        await vi.advanceTimersByTimeAsync(10 * 60_000);
        expect(asked).toHaveLength(0);
        vi.stubGlobal('document', { hidden: false });
        for (const s of ['AAPL', 'GOLD', 'SPY', 'USD/JPY', 'XAU/USD']) await pair.p.getBars(s, '60', { limit: 1 });
        await vi.advanceTimersByTimeAsync(15_000);
        expect(asked).toHaveLength(5);
        await vi.advanceTimersByTimeAsync(60_000);
        expect(asked).toHaveLength(6);
        pair.stop();
    });
});

describe('symbols', () => {
    it('lists stocks, ETFs, pairs and metals under their exchange, without a key', async () => {
        const urls: string[] = [];
        const real = fetch;
        vi.stubGlobal('fetch', (u: string) => (urls.push(u), real(u)));
        const list = await provider().listSymbols();
        expect(list).toEqual([
            { ticker: 'XAU/USD', description: 'Gold Spot / USD', type: 'commodity' },
            { ticker: 'EUR/USD', description: 'Euro / US Dollar', type: 'forex' },
            { ticker: 'USD/JPY', description: 'US Dollar / Japanese Yen', type: 'forex' },
            { ticker: 'AAPL', description: 'Apple Inc.', type: 'stock', prefix: 'NASDAQ' },
            { ticker: 'GOLD', description: 'Gold.com, Inc.', type: 'stock', prefix: 'NYSE' },
            { ticker: 'SPY', description: 'S&P 500 ETF', type: 'etf', prefix: 'NYSE' },
        ]);
        expect(urls.some((u) => u.includes('apikey'))).toBe(false);
    });

    it('states what each kind is quoted in and when it trades', async () => {
        const p = provider();
        expect(await p.getSymbolInfo('AAPL')).toMatchObject({ timezone: 'America/New_York', session: '0930-1600', mintick: 0.01, currency: 'USD' });
        expect(await p.getSymbolInfo('USD/JPY')).toMatchObject({ session: '24x7', mintick: 0.001, volume: false, type: 'forex', currency: 'JPY' });
        expect(await p.getSymbolInfo('EUR/USD')).toMatchObject({ mintick: 0.00001 });
        expect(await p.getSymbolInfo('XAU/USD')).toMatchObject({ mintick: 0.01, type: 'commodity' });
        expect(await p.getSymbolInfo('NOPE')).toBeUndefined();
    });

    it('asks again after the lists could not be had', async () => {
        const real = fetch;
        vi.stubGlobal('fetch', () => Promise.reject(new Error('offline')));
        const p = provider();
        await expect(p.listSymbols()).rejects.toThrow();
        vi.stubGlobal('fetch', real);
        expect(await p.listSymbols()).toHaveLength(6);
    });
});

describe('US market hours', () => {
    const year = (y: number): string[] => usMarketHours(Date.UTC(y, 0, 1), Date.UTC(y + 1, 0, 1)).map(([s]) => iso(s).slice(0, 10));
    const closedOn = (y: number): string[] => {
        const open = new Set(year(y));
        const out: string[] = [];
        for (let d = Date.UTC(y, 0, 1); d < Date.UTC(y + 1, 0, 1); d += 24 * HOUR) if (![0, 6].includes(new Date(d).getUTCDay()) && !open.has(iso(d).slice(0, 10))) out.push(iso(d).slice(5, 10));
        return out;
    };

    it('keeps the exchanges\' published holidays', () => {
        expect(closedOn(2024)).toEqual(['01-01', '01-15', '02-19', '03-29', '05-27', '06-19', '07-04', '09-02', '11-28', '12-25']);
        expect(closedOn(2026)).toEqual(['01-01', '01-19', '02-16', '04-03', '05-25', '06-19', '07-03', '09-07', '11-26', '12-25']);
        expect(closedOn(2022)).toEqual(['01-17', '02-21', '04-15', '05-30', '06-20', '07-04', '09-05', '11-24', '12-26']); // New Year's Day was a Saturday
    });

    it('keep a candle that reaches into the weekend, or out of it', () => {
        const at = (d: number, h: number, len: number): boolean => inSpotWeekend(Date.UTC(2026, 11, d, h), Date.UTC(2026, 11, d, h + len));
        expect([at(18, 20, 4), at(19, 0, 4), at(20, 16, 4), at(20, 20, 4), at(21, 0, 4)]).toEqual([false, true, true, false, false]);
        expect(inSpotWeekend(Date.UTC(2026, 6, 3, 21), Date.UTC(2026, 6, 3, 22))).toBe(true); // an hour earlier in summer
    });

    it('follows daylight saving time and closes early on the eves', () => {
        const on = (y: number, m: number, d: number, extended = false): string[] => usMarketHours(Date.UTC(y, m - 1, d, 12), Date.UTC(y, m - 1, d, 20, 30), extended).flat().map((t) => iso(t).slice(5, 16));
        expect(on(2026, 3, 6)).toEqual(['03-06T14:30', '03-06T21:00']);
        expect(on(2026, 3, 9)).toEqual(['03-09T13:30', '03-09T20:00']);
        expect(on(2026, 12, 24)).toEqual(['12-24T14:30', '12-24T18:00']);
        expect(on(2026, 11, 27)).toEqual(['11-27T14:30', '11-27T18:00']);
        expect(on(2026, 12, 23, true)).toEqual(['12-23T09:00', '12-24T01:00']);
        // The evening before still counts after midnight in UTC.
        expect(usMarketHours(Date.UTC(2026, 11, 24, 0, 30), Date.UTC(2026, 11, 24, 0, 40), true)).toHaveLength(1);
    });
});
