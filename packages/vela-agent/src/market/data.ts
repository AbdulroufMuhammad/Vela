// Candles of the chart's symbol on any timeframe, without moving the chart. In a replay the
// provider still answers with everything it has, so what the replay hides is cut off here.
import { timeframeToMs, type OHLCV, type Vela } from '@luxalgo/vela';

const FRESH_MS = 20_000;
const cache = new WeakMap<Vela, Map<string, { at: number; bars: Promise<OHLCV[]> }>>();

export async function barsAt(chart: Vela, timeframe: string | undefined, count = 500): Promise<OHLCV[]> {
    const here = String(chart.market.timeframe ?? '').toUpperCase();
    const tf = timeframe?.trim().toUpperCase() || here;
    if (tf === here) return chart.bars({ limit: count });
    const found = chart.data.resolve(chart.market.symbol ?? '');
    const provider = found ? chart.data.providerInstance(found.provider) : undefined;
    if (!found || !provider || chart.market.offline) return [];

    let kept = cache.get(chart);
    if (!kept) cache.set(chart, (kept = new Map()));
    const key = `${found.provider}:${found.ticker} ${tf} ${count}`;
    let entry = kept.get(key);
    if (!entry || Date.now() - entry.at > FRESH_MS) {
        entry = { at: Date.now(), bars: provider.getBars(found.ticker, tf, { limit: count }) };
        kept.set(key, entry);
        entry.bars.catch(() => kept.delete(key));
    }
    const bars = await entry.bars;
    if (!chart.replay.state.active) return bars;
    const shown = chart.bars({ limit: 1 })[0];
    if (!shown) return [];
    // Only bars that had closed by the end of the last bar shown: a later close would be news from the future.
    const end = shown.time + timeframeToMs(here);
    return bars.filter((b) => b.time + timeframeToMs(tf) <= end);
}

/** The timeframes worth reading around one: two above it, itself, one below. */
export function ladder(timeframe: string): string[] {
    const steps = ['1', '5', '15', '60', '240', 'D', 'W', 'M'];
    const ms = timeframeToMs(timeframe);
    const above = steps.filter((s) => timeframeToMs(s) >= ms * 3).slice(0, 2);
    const below = steps.filter((s) => timeframeToMs(s) * 3 <= ms).slice(-1);
    return [...above.reverse(), timeframe, ...below];
}
