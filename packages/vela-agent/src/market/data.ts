// Candles of the chart's symbol on any timeframe, without moving the chart. In a replay the
// provider still answers with everything it has, so what the replay hides is cut off here.
import { timeframeToMs, type OHLCV, type Vela } from '@luxalgo/vela';

const FRESH_MS = 20_000;
const cache = new WeakMap<Vela, Map<string, { at: number; bars: Promise<OHLCV[]> }>>();

/** Where the last switch of timeframe left a replay, and the time it had reached before. */
const reached = new WeakMap<Vela, { cursor: number; timeframe: string; end: number }>();

/**
 * What time it is in a replay: the end of its last candle, or null outside one. A bigger timeframe
 * shows only candles that were over by then, so on the weekly chart the clock is ahead of the candles.
 */
export function replayClock(chart: Vela): number | null {
    const { active, cursorTime } = chart.replay.state;
    if (!active || cursorTime === null) return null;
    const timeframe = String(chart.market.timeframe ?? '');
    const kept = reached.get(chart);
    return kept?.cursor === cursorTime && kept.timeframe === timeframe ? kept.end : cursorTime + timeframeToMs(timeframe);
}

/** After a switch of timeframe: bring the replay back up to the time it had reached. */
export async function catchUp(chart: Vela, end: number): Promise<void> {
    const timeframe = String(chart.market.timeframe ?? '');
    const size = timeframeToMs(timeframe);
    if ((chart.replay.state.cursorTime ?? end) + size < end) await chart.replay.start({ from: end - size });
    const cursor = chart.replay.state.cursorTime;
    if (cursor !== null) reached.set(chart, { cursor, timeframe, end });
}

export async function barsAt(chart: Vela, timeframe: string | undefined, count = 500): Promise<OHLCV[]> {
    const here = String(chart.market.timeframe ?? '').toUpperCase();
    const tf = timeframe?.trim().toUpperCase() || here;
    const loaded = tf === here ? chart.bars({ limit: count }) : [];
    if (loaded.length >= count) return loaded;
    const found = chart.data.resolve(chart.market.symbol ?? '');
    const provider = found ? chart.data.providerInstance(found.provider) : undefined;
    if (!found || !provider || chart.market.offline) return loaded;

    const shown = chart.replay.state.active ? chart.bars({ limit: 1 })[0] : undefined;
    if (chart.replay.state.active && !shown) return [];
    const end = shown && (replayClock(chart) ?? shown.time + timeframeToMs(here));
    let kept = cache.get(chart);
    if (!kept) cache.set(chart, (kept = new Map()));
    const key = `${found.provider}:${found.ticker} ${tf} ${count} ${end ?? ''}`;
    let entry = kept.get(key);
    if (!entry || Date.now() - entry.at > FRESH_MS) {
        entry = { at: Date.now(), bars: provider.getBars(found.ticker, tf, { limit: count, ...(end ? { to: end - 1 } : {}) }) };
        kept.set(key, entry);
        entry.bars.catch(() => kept.delete(key));
    }
    const bars = await entry.bars;
    // Only bars that had closed by then: a later close would be news from the future.
    const seen = end ? bars.filter((b) => b.time + timeframeToMs(tf) <= end) : bars;
    return seen.length > loaded.length ? seen : loaded;
}

/** The timeframes worth reading around one: two above it, itself, one below. */
export function ladder(timeframe: string): string[] {
    const steps = ['1', '5', '15', '60', '240', 'D', 'W', 'M'];
    const ms = timeframeToMs(timeframe);
    const above = steps.filter((s) => timeframeToMs(s) >= ms * 3).slice(0, 2);
    const below = steps.filter((s) => timeframeToMs(s) * 3 <= ms).slice(-1);
    return [...above.reverse(), timeframe, ...below];
}
