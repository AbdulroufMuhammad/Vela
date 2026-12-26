import type { OHLCV } from '@luxalgo/vela';
import { levels, swings } from '../market/measure';
import { APPROACH, marketState, MIN_BARS } from '../market/state';
import { barRows, isoTime, num, readTime, short } from './format';
import { studied, TIMEFRAME } from './study';
import { ToolError, type AgentTool, type ToolContext } from './types';

export function loadedBars({ chart }: Pick<ToolContext, 'chart'>): OHLCV[] {
    const bars = chart.bars();
    if (bars.length === 0) throw new ToolError('The chart has no candles loaded for this market.');
    return bars;
}

export const getMarket: AgentTool = {
    name: 'get_market',
    description: 'What the chart shows: symbol, timeframe, last price, the time range loaded, indicators and the number of drawings.',
    parameters: { type: 'object', properties: {} },
    run(_args, ctx) {
        const { chart } = ctx;
        const bars = loadedBars(ctx);
        const first = bars[0]!;
        const last = bars[bars.length - 1]!;
        const view = chart.getVisibleRange();
        const facts = chart.symbolFacts();
        return {
            symbol: chart.market.symbol,
            timeframe: chart.market.timeframe,
            last_price: num(last.close),
            last_bar_opened: isoTime(last.time),
            last_bar_may_still_be_open: true,
            bars_loaded: bars.length,
            first_bar: isoTime(first.time),
            ...(view ? { visible: { from: isoTime(view.from), to: isoTime(view.to) } } : {}),
            ...(facts?.mintick ? { smallest_price_step: facts.mintick } : {}),
            has_volume: facts?.volume !== false && bars.some((b) => (b.volume ?? 0) > 0),
            indicators: chart.indicators().map((i) => ({ id: i.id, title: i.title, visible: i.visible })),
            drawings: chart.drawings.all().length,
        };
    },
};

export const measureMarket: AgentTool = {
    name: 'measure_market',
    description:
        'Measures the kind of market on the chart by fixed rules: trend, range, volatile, transition or mixed, with volatility, swing structure and volume, and how to analyze that kind. Call it before choosing tools.',
    parameters: { type: 'object', properties: { timeframe: TIMEFRAME } },
    async run(args: { timeframe?: string }, ctx) {
        const bars = await studied(ctx, args.timeframe);
        const m = marketState(bars);
        if (!m) throw new ToolError(`At least ${MIN_BARS} moving candles are needed to measure the market; ${bars.length} are loaded.`);
        return {
            regime: m.regime,
            volatility: m.volatility,
            approach: APPROACH[m.regime],
            measured_over_bars: m.window,
            move_in_atr: short(m.moveAtr),
            move_last_30_bars_in_atr: short(m.recentMoveAtr),
            straightness_0_to_1: short(m.fit),
            adx: m.adx === null ? null : short(m.adx),
            atr: num(m.atr),
            atr_percent: short(m.atrPercent),
            atr_vs_usual: short(m.atrRatio),
            swing_highs: m.highs,
            swing_lows: m.lows,
            volume_last_20_vs_average: m.volumeRatio === null ? null : short(m.volumeRatio),
            position_in_range_0_low_1_high: short(m.rangePosition),
        };
    },
};

export const getCandles: AgentTool = {
    name: 'get_candles',
    description: 'Loaded candles, oldest first. Without a range: the newest ones. The last candle may still be forming.',
    parameters: {
        type: 'object',
        properties: {
            count: { type: 'integer', minimum: 1, maximum: 500, description: 'How many, the newest of the range. Default 60.' },
            from: { type: 'string', description: 'UTC time, inclusive, e.g. 2026-01-31T14:00Z' },
            to: { type: 'string', description: 'UTC time, inclusive' },
        },
    },
    run(args: { count?: number; from?: string; to?: string }, ctx) {
        loadedBars(ctx);
        const range = {
            ...(args.from ? { from: readTime(args.from, 'from') } : {}),
            ...(args.to ? { to: readTime(args.to, 'to') } : {}),
        };
        const found = ctx.chart.bars({ ...range, limit: args.count ?? 60 });
        if (found.length === 0) throw new ToolError('No loaded candle falls in that range. get_market gives the times loaded.');
        return barRows(found);
    },
};

const STRENGTH = { type: 'integer', minimum: 2, maximum: 20, description: 'Bars on each side a turning point must beat. Default 3; higher keeps only major ones.' } as const;

export const findSwings: AgentTool = {
    name: 'find_swings',
    description: 'The confirmed swing highs and lows, with exact times and prices to anchor trend lines, channels, Fibonacci tools and patterns on.',
    parameters: {
        type: 'object',
        properties: { timeframe: TIMEFRAME, strength: STRENGTH, count: { type: 'integer', minimum: 2, maximum: 100, description: 'How many, the newest. Default 20.' } },
    },
    async run(args: { timeframe?: string; strength?: number; count?: number }, ctx) {
        const found = swings(await studied(ctx, args.timeframe), args.strength ?? 3).slice(-(args.count ?? 20));
        return { swings: found.map((s) => ({ kind: s.kind, time: isoTime(s.time), price: num(s.price) })) };
    },
};

export const findLevels: AgentTool = {
    name: 'find_levels',
    description: 'Support and resistance: prices where two or more swings met, nearest to the last price first, with their touches.',
    parameters: { type: 'object', properties: { timeframe: TIMEFRAME, strength: STRENGTH } },
    async run(args: { timeframe?: string; strength?: number }, ctx) {
        const found = levels(await studied(ctx, args.timeframe), args.strength ?? 3).slice(0, 16);
        return {
            levels: found.map((l) => ({
                price: num(l.price),
                role: l.role,
                touches: l.touches,
                first_touch: isoTime(l.firstTouch),
                last_touch: isoTime(l.lastTouch),
                distance_in_atr: short(l.distanceAtr),
            })),
        };
    },
};
