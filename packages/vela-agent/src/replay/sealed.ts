// A market that ends at a moment in the past. What came later is not hidden behind it but absent:
// no tool, chart or bug can show what this source never hands out.
import { timeframeToMs, type DataProvider, type OHLCV } from '@luxalgo/vela';

/** When a candle that opened at `time` closed. */
function closeOf(time: number, timeframe: string): number {
    const months = /^(\d*)M$/i.exec(timeframe.trim());
    if (!months) return time + timeframeToMs(timeframe);
    const d = new Date(time);
    return Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + Number(months[1] || 1), d.getUTCDate());
}

/**
 * `source` as it was at `until`: only candles that had closed by then, and no live prices. After the
 * last one comes a blank candle at its closing price, because a chart replays only where a candle is
 * left to show.
 */
export function sealed(source: DataProvider, until: number): DataProvider {
    return {
        async getBars(ticker, timeframe, range) {
            const open = range.to === undefined || range.to >= until;
            const got = await source.getBars(ticker, timeframe, open ? { ...range, to: until - 1 } : range);
            const bars = got.filter((b) => closeOf(b.time, timeframe) <= until);
            const last = bars[bars.length - 1];
            if (!open || !last) return bars;
            const blank: OHLCV = { time: closeOf(last.time, timeframe), open: last.close, high: last.close, low: last.close, close: last.close, volume: 0 };
            return [...bars, blank];
        },
        ...(source.info ? { info: () => ({ ...source.info!(), capabilities: { enumerate: Boolean(source.listSymbols), stream: false, symbolInfo: Boolean(source.getSymbolInfo) } }) } : {}),
        ...(source.listSymbols ? { listSymbols: () => source.listSymbols!() } : {}),
        ...(source.getSymbolInfo ? { getSymbolInfo: (ticker: string) => source.getSymbolInfo!(ticker) } : {}),
    };
}
