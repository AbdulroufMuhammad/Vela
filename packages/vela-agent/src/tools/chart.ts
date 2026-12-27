import { chartTypes, priceStyleApplies } from '@luxalgo/vela/plugin';
import { catchUp, replayClock } from '../market/data';
import { barRows, isoTime, readTime } from './format';
import { loadedBars } from './market';
import { ToolError, type AgentTool, type ToolContext } from './types';

export const searchSymbols: AgentTool = {
    name: 'search_symbols',
    description: 'The symbols the chart can load, by ticker or name.',
    parameters: { type: 'object', properties: { search: { type: 'string' } }, required: ['search'] },
    async run(args: { search: string }, { chart }) {
        await chart.data.ready();
        const q = args.search.trim().toLowerCase();
        const hits = chart.data.symbols().filter((s) => `${s.ticker} ${s.description ?? ''}`.toLowerCase().includes(q));
        if (hits.length === 0) throw new ToolError(`No symbol matches "${args.search}".`);
        // The ticker someone types is more often its start than its middle.
        const rank = (t: string): number => (t.toLowerCase() === q ? 0 : t.toLowerCase().startsWith(q) ? 1 : 2);
        const top = hits.sort((a, b) => rank(a.ticker) - rank(b.ticker) || a.ticker.length - b.ticker.length).slice(0, 20);
        return { symbols: top.map((s) => ({ symbol: s.ticker, ...(s.description ? { name: s.description } : {}) })), matches: hits.length };
    },
};

export const switchMarket: AgentTool = {
    name: 'switch_market',
    description:
        'Loads another timeframe or symbol on the chart, for the bigger picture or a closer look. Drawings keep their times and prices across timeframes. Change the symbol only before drawing anything.',
    writes: true,
    parameters: {
        type: 'object',
        properties: {
            timeframe: { type: 'string', description: 'Minutes, or D, W, M: 1, 5, 15, 30, 60, 240, D, W, M' },
            symbol: { type: 'string', description: 'From search_symbols' },
        },
    },
    async run(args: { timeframe?: string; symbol?: string }, ctx) {
        const { chart, journal } = ctx;
        const from = { symbol: chart.market.symbol, timeframe: chart.market.timeframe };
        const to = { symbol: args.symbol?.trim() || from.symbol, timeframe: args.timeframe?.trim().toUpperCase() || from.timeframe };
        if (chart.market.offline) throw new ToolError('This chart shows a fixed set of candles: there is no other market to load.');
        if (!/^(\d{1,4}|\d{0,2}[DWM])$/.test(to.timeframe ?? '')) throw new ToolError(`"${args.timeframe}" is not a timeframe. Use minutes (15, 60, 240) or D, W, M.`);
        const newSymbol = to.symbol !== from.symbol;
        if (!newSymbol && to.timeframe === from.timeframe) throw new ToolError('The chart already shows that market.');
        if (newSymbol) {
            // Changing the symbol ends a replay, and with it hands over the candles it was hiding.
            if (chart.replay.state.active) throw new ToolError('The symbol cannot change during a replay.');
            if (journal.drawings.size) throw new ToolError('Your drawings belong to the symbol on the chart. Finish this one, or remove them first.');
            await chart.data.ready();
            const known = chart.data.symbols();
            const bare = to.symbol!.split(':').pop()!.toLowerCase();
            if (known.length && !known.some((s) => s.ticker.toLowerCase() === bare)) throw new ToolError(`"${args.symbol}" is not a symbol here. Look it up with search_symbols.`);
        }
        await load(ctx, to);
        if (chart.bars().length === 0) {
            await load(ctx, from);
            throw new ToolError(`${to.symbol} has no candles at ${to.timeframe}; the chart is back on ${from.symbol} ${from.timeframe}.`);
        }
        journal.switched(from, to);
        const bars = loadedBars(ctx);
        return { ...to, bars_loaded: bars.length, first_bar: isoTime(bars[0]!.time), latest: barRows(bars.slice(-3)) };
    },
};

async function load({ chart, signal }: ToolContext, market: { symbol?: string; timeframe?: string }): Promise<void> {
    const replaying = chart.replay.state.active;
    const clock = replayClock(chart);
    await chart.setMarket(market);
    await chart.ready();
    if (!replaying) return;
    // A replay picks up again on the new candles a moment after they land. Until it has, the
    // chart holds candles from after its cursor, which nobody may read.
    const until = Date.now() + 15_000;
    while (chart.replay.state.cursorTime === null) {
        if (signal.aborted) return;
        if (!chart.replay.state.active || Date.now() > until) throw new ToolError('The replay did not carry over to that timeframe.');
        await new Promise((r) => setTimeout(r, 50));
    }
    if (clock !== null) await catchUp(chart, clock);
}

const BUILTIN_STYLES = ['candles', 'bars', 'line', 'area'];

export const setChartStyle: AgentTool = {
    name: 'set_chart_style',
    description: 'How the price is drawn (candles, bars, line, area, Heikin Ashi and others). It changes the look only: every tool still reads the real prices.',
    writes: true,
    parameters: { type: 'object', properties: { style: { type: 'string' } }, required: ['style'] },
    run(args: { style: string }, { chart, journal }) {
        const known = [...new Set([...BUILTIN_STYLES, ...chartTypes().map((t) => t.id)])].filter((s) => priceStyleApplies(s, chart.symbolFacts()));
        if (!known.includes(args.style)) throw new ToolError(`"${args.style}" is not a style here. Styles: ${known.join(', ')}.`);
        const from = chart.renderer.get('priceStyle');
        chart.renderer.set('priceStyle', args.style);
        journal.restyled(from, args.style);
        return { style: args.style };
    },
};

export const setView: AgentTool = {
    name: 'set_view',
    description: 'Scrolls and zooms the chart so the user sees the part you analyzed.',
    writes: true,
    parameters: {
        type: 'object',
        properties: {
            last_bars: { type: 'integer', minimum: 10, maximum: 5000, description: 'Show the newest candles' },
            from: { type: 'string', description: 'UTC, with `to`, instead of last_bars' },
            to: { type: 'string' },
        },
    },
    run(args: { last_bars?: number; from?: string; to?: string }, ctx) {
        const bars = loadedBars(ctx);
        const last = bars[bars.length - 1]!.time;
        let range: { from: number; to: number };
        if (args.last_bars) {
            const first = bars[Math.max(0, bars.length - args.last_bars)]!.time;
            range = { from: first, to: last + (last - first) * 0.15 };
        } else if (args.from && args.to) range = { from: readTime(args.from, 'from'), to: readTime(args.to, 'to') };
        else throw new ToolError('Give last_bars, or both from and to.');
        if (range.to <= range.from) throw new ToolError('from must be before to.');
        ctx.chart.setVisibleRange(range);
        return { from: isoTime(range.from), to: isoTime(range.to) };
    },
};
