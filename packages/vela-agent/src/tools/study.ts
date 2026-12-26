// The analyst's instruments beyond the plain candle: each one measures, names its evidence and
// gives exact points to draw on. All of them read any timeframe without moving the user's chart.
import type { OHLCV } from '@luxalgo/vela';
import { confluence, type Evidence } from '../market/confluence';
import { barsAt, ladder } from '../market/data';
import { baseRate } from '../market/idea';
import { openGaps, orderBlocks, periodLevels, pools, sweeps, type Zone } from '../market/liquidity';
import { alternating, ema, levels, pivots, usualAtr } from '../market/measure';
import { divergences, rsi } from '../market/momentum';
import { plans } from '../market/plan';
import { candlePatterns, chartPatterns } from '../market/patterns';
import { volumeProfile } from '../market/profile';
import { marketState, MIN_BARS } from '../market/state';
import { stopPlaces } from '../market/stops';
import { structure } from '../market/structure';
import { costOf } from './cost';
import { isoTime, num, short } from './format';
import type { JsonSchema } from './schema';
import { ToolError, type AgentTool, type ToolContext } from './types';

export const TIMEFRAME: JsonSchema = { type: 'string', description: 'Minutes, or D, W, M. Default: the chart\'s own.' };
const STRENGTH: JsonSchema = { type: 'integer', minimum: 2, maximum: 20, description: 'Bars on each side a turning point must beat. Default 3; 5 to 8 keeps the major ones.' };

/** The candles to study, on the chart's timeframe or another; refuses when there are too few. */
export async function studied({ chart }: ToolContext, timeframe?: string): Promise<OHLCV[]> {
    if (timeframe && !/^(\d{1,4}|\d{0,2}[DWM])$/i.test(timeframe.trim())) throw new ToolError(`"${timeframe}" is not a timeframe. Use minutes (15, 60, 240) or D, W, M.`);
    const bars = await barsAt(chart, timeframe);
    if (bars.length < MIN_BARS) throw new ToolError(`Only ${bars.length} candles on ${timeframe ?? 'this timeframe'}; at least ${MIN_BARS} are needed.`);
    return bars;
}

/** Without the bar that is still forming: what it shows can still be undone. */
function closed({ chart }: ToolContext, bars: OHLCV[]): OHLCV[] {
    return chart.replay.state.active ? bars : bars.slice(0, -1);
}

const newest = <T>(list: readonly T[], n: number): T[] => list.slice(-n).reverse();
const lastOf = (bars: readonly OHLCV[]): OHLCV => bars[bars.length - 1]!;
const zone = (z: Zone) => ({ side: z.side, top: num(z.top), bottom: num(z.bottom), time: isoTime(z.time), ...(z.whole ? { partly_filled_from: { top: num(z.whole.top), bottom: num(z.whole.bottom) } } : {}) });

export const readTimeframes: AgentTool = {
    name: 'read_timeframes',
    description:
        'The same market on several timeframes at once, from the biggest down: kind of market, structure, the price that would turn it, averages, momentum and nearest levels. Start here: the bigger picture decides which side the smaller one is worth trading on.',
    parameters: { type: 'object', properties: { timeframes: { type: 'array', maxItems: 5, items: { type: 'string' }, description: 'Default: two above the chart\'s, its own, one below' } } },
    async run(args: { timeframes?: string[] }, ctx) {
        const list = args.timeframes?.length ? args.timeframes : ladder(ctx.chart.market.timeframe ?? '60');
        const rows = await Promise.all(
            list.map(async (timeframe) => {
                try {
                    const bars = await studied(ctx, timeframe);
                    const state = marketState(bars);
                    const s = structure(closed(ctx, bars), 5);
                    const closes = bars.map((b) => b.close);
                    const last = lastOf(bars).close;
                    const event = s.events[s.events.length - 1];
                    const near = levels(bars, 5);
                    const [fast, slow] = [ema(closes, 20).pop()!, ema(closes, 50).pop()!];
                    return {
                        timeframe,
                        regime: state?.regime,
                        structure: s.trend,
                        last_swings: s.swings.slice(-4).map((w) => w.label),
                        ...(event ? { last_break: { kind: event.kind === 'change' ? 'change of character' : 'break of structure', direction: event.direction, level: num(event.level), time: isoTime(event.time) } } : {}),
                        ...(s.invalidation ? { turns_if_closes_beyond: num(s.invalidation.price) } : {}),
                        averages: { ema20: num(fast), ema50: num(slow), price: last > Math.max(fast, slow) ? 'above both' : last < Math.min(fast, slow) ? 'below both' : 'between' },
                        rsi: short(rsi(bars).pop()!),
                        atr: num(usualAtr(bars)),
                        support: near.filter((l) => l.role === 'support').slice(0, 2).map((l) => num(l.price)),
                        resistance: near.filter((l) => l.role === 'resistance').slice(0, 2).map((l) => num(l.price)),
                    };
                } catch (err) {
                    return { timeframe, error: err instanceof Error ? err.message : String(err) };
                }
            }),
        );
        if (rows.every((r) => 'error' in r)) throw new ToolError(rows.map((r) => ('error' in r ? r.error : '')).join(' '));
        return { timeframes: rows };
    },
};

export const marketStructure: AgentTool = {
    name: 'market_structure',
    description:
        'The sequence of swings (HH, HL, LH, LL), each break of structure and change of character with its time and level, and the swing whose loss turns the trend.',
    parameters: { type: 'object', properties: { timeframe: TIMEFRAME, strength: STRENGTH } },
    async run(args: { timeframe?: string; strength?: number }, ctx) {
        const s = structure(closed(ctx, await studied(ctx, args.timeframe)), args.strength ?? 3);
        return {
            trend: s.trend,
            swings_newest_first: newest(s.swings, 12).map((w) => ({ label: w.label, kind: w.kind, time: isoTime(w.time), price: num(w.price) })),
            events_newest_first: newest(s.events, 8).map((e) => ({
                kind: e.kind === 'change' ? 'change of character' : 'break of structure',
                direction: e.direction,
                closed_beyond: num(e.level),
                level_from: isoTime(e.levelTime),
                at: isoTime(e.time),
            })),
            invalidation: s.invalidation ? { price: num(s.invalidation.price), time: isoTime(s.invalidation.time) } : null,
        };
    },
};

export const findLiquidity: AgentTool = {
    name: 'find_liquidity',
    description:
        'Where orders rest and where price left in a hurry (the edge of a partly filled gap is just how far price came back, not a level that stopped it): equal highs and lows, recent stop sweeps, unfilled fair value gaps, order blocks that still hold, and the previous day\'s and week\'s highs and lows.',
    parameters: { type: 'object', properties: { timeframe: TIMEFRAME } },
    async run(args: { timeframe?: string }, ctx) {
        const bars = await studied(ctx, args.timeframe);
        const done = closed(ctx, bars);
        const last = lastOf(bars).close;
        const near = <T extends { top: number; bottom: number }>(list: T[]): T[] =>
            [...list].sort((a, b) => Math.abs((a.top + a.bottom) / 2 - last) - Math.abs((b.top + b.bottom) / 2 - last)).slice(0, 5);
        return {
            last_price: num(last),
            equal_highs_and_lows: pools(done).map((p) => ({ side: p.side, price: num(p.price), times: p.times.map(isoTime) })),
            sweeps_newest_first: newest(sweeps(done).filter((s) => s.time >= done[Math.max(0, done.length - 60)]!.time), 5).map((s) => ({
                took_stops: s.side,
                swing: num(s.level),
                swing_time: isoTime(s.levelTime),
                extreme: num(s.extreme),
                at: isoTime(s.time),
            })),
            open_gaps: near(openGaps(bars)).map(zone),
            order_blocks: near(orderBlocks(done)).map(zone),
            period_levels: periodLevels(bars).map((l) => ({ name: l.name, price: num(l.price) })),
        };
    },
};

export const readVolumeProfile: AgentTool = {
    name: 'volume_profile',
    description: 'Volume by price: the point of control, the value area, and prices with much volume (they hold price) or little (price crosses them fast).',
    parameters: { type: 'object', properties: { timeframe: TIMEFRAME, count: { type: 'integer', minimum: 40, maximum: 500, description: 'Newest candles to use. Default 200.' } } },
    async run(args: { timeframe?: string; count?: number }, ctx) {
        const bars = (await studied(ctx, args.timeframe)).slice(-(args.count ?? 200));
        const p = volumeProfile(bars);
        if (!p) throw new ToolError('This market has no volume.');
        const last = lastOf(bars).close;
        return {
            from: isoTime(bars[0]!.time),
            point_of_control: num(p.poc),
            value_area: { high: num(p.valueHigh), low: num(p.valueLow) },
            price_is: last > p.valueHigh ? 'above value' : last < p.valueLow ? 'below value' : 'inside value',
            high_volume_nodes: p.highNodes.map(num),
            low_volume_nodes: p.lowNodes.map(num),
        };
    },
};

export const findDivergences: AgentTool = {
    name: 'find_divergences',
    description: 'Swings on which price and RSI (14) disagree, newest first, with both points on price and on RSI. Regular: the move tires. Hidden: the pullback is likely over.',
    parameters: { type: 'object', properties: { timeframe: TIMEFRAME, strength: STRENGTH } },
    async run(args: { timeframe?: string; strength?: number }, ctx) {
        const bars = await studied(ctx, args.timeframe);
        const at = (p: { time: number; price: number; rsi: number }) => ({ time: isoTime(p.time), price: num(p.price), rsi: short(p.rsi) });
        return {
            rsi_now: short(rsi(bars).pop()!),
            divergences: divergences(bars, args.strength ?? 3).slice(0, 5).map((d) => ({ kind: d.kind, side: d.side, from: at(d.from), to: at(d.to), bars_since: d.age })),
        };
    },
};

export const findPatterns: AgentTool = {
    name: 'find_patterns',
    description:
        'Chart patterns the latest swings form (double top, head and shoulders, triangles, wedges, channels, ranges) with their points, trigger and target, and candle patterns on the last closed candles. An empty list means none is there: do not draw one.',
    parameters: { type: 'object', properties: { timeframe: TIMEFRAME, strength: STRENGTH } },
    async run(args: { timeframe?: string; strength?: number }, ctx) {
        const bars = closed(ctx, await studied(ctx, args.timeframe));
        const found = (args.strength ? [args.strength] : [3, 5, 8]).flatMap((s) => chartPatterns(bars, s));
        const seen = new Set<string>();
        return {
            chart_patterns: found
                .filter((p) => !seen.has(p.name) && seen.add(p.name))
                .map((p) => ({
                    name: p.name,
                    side: p.side,
                    status: p.status,
                    points: p.points.map((q) => ({ time: isoTime(q.time), price: num(q.price) })),
                    ...(p.trigger.up !== undefined ? { breaks_up_above: num(p.trigger.up) } : {}),
                    ...(p.trigger.down !== undefined ? { breaks_down_below: num(p.trigger.down) } : {}),
                    ...(p.target !== undefined ? { measured_target: num(p.target) } : {}),
                })),
            candle_patterns: candlePatterns(bars).map((c) => ({ name: c.name, side: c.side, time: isoTime(c.time) })),
        };
    },
};

export const findConfluence: AgentTool = {
    name: 'find_confluence',
    description:
        'The prices where independent reasons meet: levels, volume, averages, gaps, order blocks, Fibonacci of the last leg, previous day and week, from the chart\'s timeframe and the one above. The strongest zones are the ones worth drawing.',
    parameters: { type: 'object', properties: { timeframe: TIMEFRAME } },
    async run(args: { timeframe?: string }, ctx) {
        const own = args.timeframe ?? ctx.chart.market.timeframe ?? '60';
        const bars = await studied(ctx, own);
        const up = ladder(own).slice(0, ladder(own).indexOf(own)).pop();
        const above = up ? await barsAt(ctx.chart, up).catch(() => []) : [];
        const atr = usualAtr(bars);
        const last = lastOf(bars).close;
        const all = [...evidence(bars, own), ...(up && above.length >= MIN_BARS ? evidence(above, up, 1.5) : [])];
        const zones = confluence(all, atr * 0.8).filter((z) => Math.abs((z.low + z.high) / 2 - last) <= atr * 25);
        return {
            last_price: num(last),
            atr: num(atr),
            zones: zones.slice(0, 8).map((z) => ({
                low: num(z.low),
                high: num(z.high),
                role: z.high < last ? 'support' : z.low > last ? 'resistance' : 'price is inside it',
                distance_in_atr: short(Math.max(0, z.low - last, last - z.high) / atr),
                score: short(z.score),
                reasons: z.reasons,
            })),
        };
    },
};

function evidence(bars: readonly OHLCV[], tf: string, factor = 1): Evidence[] {
    const out: Evidence[] = [];
    const add = (name: string, price: number, weight: number): void => {
        if (Number.isFinite(price)) out.push({ name: `${name} (${tf})`, price, weight: weight * factor });
    };
    for (const l of levels(bars, 5)) add(`level with ${l.touches} touches`, l.price, Math.min(3, l.touches / 1.5));
    const closes = bars.map((b) => b.close);
    for (const n of [20, 50, 200]) if (bars.length > n) add(`EMA ${n}`, ema(closes, n).pop()!, n === 200 ? 1.5 : 1);
    const p = volumeProfile(bars.slice(-200));
    if (p) {
        add('point of control', p.poc, 2);
        add('value area high', p.valueHigh, 1);
        add('value area low', p.valueLow, 1);
    }
    for (const g of openGaps(bars)) add(`${g.side} gap`, (g.top + g.bottom) / 2, 1);
    for (const b of orderBlocks(bars)) add(`${b.side} order block`, (b.top + b.bottom) / 2, 1);
    for (const l of periodLevels(bars)) add(l.name, l.price, 1.5);
    const [a, b] = alternating(pivots(bars, 8)).slice(-2);
    if (a && b) for (const r of [0.382, 0.5, 0.618]) add(`${r} retracement`, b.price + (a.price - b.price) * r, r === 0.5 ? 0.8 : 1.2);
    return out;
}

export const planTrade: AgentTool = {
    name: 'plan_trade',
    description:
        'Finds the entry, stop and target with the most reward for the risk, once you know the direction and roughly where to enter. It tries your entry and better prices near it, stops just past real turning points (also of the timeframe below), and targets just before real levels; leaves out what clearly did worse from past moments; and puts the highest reward to risk first.',
    parameters: {
        type: 'object',
        properties: { direction: { type: 'string', enum: ['long', 'short'] }, entry: { type: 'number', description: 'Where you would enter: the price now, or the level you wait for' }, timeframe: TIMEFRAME },
        required: ['direction', 'entry'],
    },
    async run(args: { direction: 'long' | 'short'; entry: number; timeframe?: string }, ctx) {
        const bars = closed(ctx, await studied(ctx, args.timeframe));
        const atr = usualAtr(bars);
        const price = lastOf(bars).close;
        if (Math.abs(args.entry - price) > 10 * atr) throw new ToolError(`${args.entry} is more than 10 average candles from the price, ${num(price)}. Check the number.`);
        const timeframe = String(args.timeframe ?? ctx.chart.market.timeframe ?? '60').toUpperCase();
        const rungs = ladder(timeframe);
        const below = rungs[rungs.length - 1]!;
        const finer = below === timeframe ? [] : closed(ctx, await barsAt(ctx.chart, below).catch(() => []));
        const found = plans(bars, { direction: args.direction, entry: args.entry, cost: costOf(ctx.chart), timeframe, finer: { timeframe: below, bars: finer } });
        if (found.length === 0) return { plans: [], note: 'No stop and target with a turning point behind them give at least 1.5 to 1 here. Wait for a better entry, or say there is no trade.' };
        const away = (p: number, from: number): string => `${short((100 * Math.abs(p - from)) / from)}%`;
        return {
            plans: found.slice(0, 4).map((p) => ({
                entry: num(p.entry),
                stop: num(p.stop),
                stop_away: away(p.stop, p.entry),
                stop_behind: `${num(p.behind.price)}, ${isoTime(p.behind.time)}, ${p.behind.timeframe}`,
                target: num(p.target),
                target_away: away(p.target, p.entry),
                reward_to_risk: short(p.rewardToRisk),
                same_distances_in_the_past: { entry_reached: short(p.filled), won: short(p.won), average_r_after_costs: short(p.average), trades: p.trades },
            })),
            note: 'Best first. The first is a proposal: take the next when the structure speaks against its stop or target. A high ratio wins less often, so tell the user the share that won.',
        };
    },
};

export const testIdea: AgentTool = {
    name: 'test_idea',
    description:
        'Checks a trade idea before you offer it: risk and reward, the stop\'s distance in average ranges, whether a swing protects it, which nearer or farther stops have a turning point behind them and what each was worth, and how often the same distances won on this market\'s own past candles against the rate it needs to break even.',
    parameters: {
        type: 'object',
        properties: { direction: { type: 'string', enum: ['long', 'short'] }, entry: { type: 'number' }, stop: { type: 'number' }, target: { type: 'number' }, timeframe: TIMEFRAME },
        required: ['direction', 'entry', 'stop', 'target'],
    },
    async run(args: { direction: 'long' | 'short'; entry: number; stop: number; target: number; timeframe?: string }, ctx) {
        const long = args.direction === 'long';
        const risk = (args.entry - args.stop) * (long ? 1 : -1);
        const reward = (args.target - args.entry) * (long ? 1 : -1);
        if (risk <= 0 || reward <= 0) throw new ToolError(`A ${args.direction} needs its stop ${long ? 'below' : 'above'} the entry and its target on the other side.`);
        const bars = await studied(ctx, args.timeframe);
        const done = closed(ctx, bars);
        const atr = usualAtr(bars);
        const trade = { long, stop: risk, target: reward, horizon: 100 };
        const [any, trend] = [baseRate(done, trade), baseRate(done, { ...trade, trend: true })];
        const needed = risk / (risk + reward);
        const guard = pivots(done, 3).filter((p) => p.kind === (long ? 'low' : 'high') && (long ? p.price > args.stop && p.price < args.entry : p.price < args.stop && p.price > args.entry));
        const own = String(args.timeframe ?? ctx.chart.market.timeframe ?? '60').toUpperCase();
        const rungs = ladder(own);
        const below = rungs[rungs.length - 1]!;
        const finer = below === own ? [] : await barsAt(ctx.chart, below).catch(() => []);
        const places = stopPlaces([{ timeframe: own, bars: done }, { timeframe: below, bars: closed(ctx, finer) }], long, args.entry, atr);
        const cost = costOf(ctx.chart) * args.entry;
        const worth = (away: number) => {
            const past = baseRate(done, { ...trade, stop: away });
            return {
                away: `${short((100 * away) / args.entry)}%`,
                in_atr: short(away / atr),
                reward_to_risk: short(reward / away),
                ...(past.cases >= 20 ? { won_at_any_start: short(past.hit), average_r_after_costs: short(past.hit * (reward / away) - (1 - past.hit) - cost / away) } : {}),
            };
        };
        const nearer = places.filter((p) => Math.abs(args.entry - p.stop) < risk - 0.3 * atr);
        const rate = (r: { cases: number; hit: number }) => (r.cases >= 20 ? { won: short(r.hit), cases: r.cases } : { cases: r.cases, note: 'too few to say' });
        const warnings = [
            ...(risk < atr ? [`The stop is only ${short(risk / atr)} average ranges away: ordinary noise reaches it.`] : []),
            ...(guard.length === 0 ? ['No swing stands between the entry and the stop, so nothing on the chart protects it.'] : []),
            ...(risk > 1.2 * atr && nearer.length ? ['The stop is wide, and nearer ones in other_stops also have a turning point behind them. Take the nearest whose break would really prove the idea wrong, or keep this one and say why.'] : []),
            ...(reward / risk < 1.5 ? ['The reward is less than 1.5 times the risk.'] : []),
            ...(trend.cases >= 20 && trend.hit < needed ? ['These distances lost money on past candles, even with the trend.'] : []),
        ];
        return {
            reward_to_risk: short(reward / risk),
            this_stop: worth(risk),
            other_stops: places.filter((p) => Math.abs(Math.abs(args.entry - p.stop) - risk) >= 0.2 * atr).map((p) => ({ stop: num(p.stop), behind: `the ${long ? 'low' : 'high'} of ${isoTime(p.behind.time)} at ${num(p.behind.price)}, ${p.behind.timeframe}`, ...worth(Math.abs(args.entry - p.stop)) })),
            target_in_atr: short(reward / atr),
            entry_from_price_in_atr: short((args.entry - lastOf(bars).close) / atr),
            win_rate_needed: short(needed),
            past_rate_any_start: rate(any),
            past_rate_with_the_trend: rate(trend),
            note: 'Past starts overlap and say what the distances are worth, not what this setup is worth.',
            warnings,
        };
    },
};
