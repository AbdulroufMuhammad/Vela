// Choosing how to trade a market by what worked in it: ready-made strategies, the model's own, and
// what followed moments like this one.
import { timeframeToMs, type Vela } from '@luxalgo/vela';
import { barsAt } from '../market/data';
import { anyMoment, backtest, judge, Past, pickedThen, standing, tally, type Strategy, type Tally, type Verdict } from '../strategy/backtest';
import { outlook, type Odds } from '../strategy/outlook';
import { PRESETS } from '../strategy/presets';
import { LANGUAGE, RuleError } from '../strategy/rules';
import { isoTime, num, short } from './format';
import { TIMEFRAME } from './study';
import { ToolError, type AgentTool, type ToolContext } from './types';

const CANDLES = 3000;
const FEWEST = 300;
/** What entering and leaving usually costs together, as a share of the price: fees and the spread. */
const COSTS: Readonly<Record<string, number>> = { crypto: 0.001, forex: 0.0002, stock: 0.0004, etf: 0.0003, commodity: 0.0003 };
const BEST: readonly Verdict[] = ['strong', 'some support', 'no edge', 'too few trades', 'loses'];

let kept: { key: string; past: Past; picks?: Tally } | null = null;
/** The strategies tried on each market, by their rules: the more, the better the best looks by luck. */
const tried = new Map<string, Set<string>>();

async function pastOf(ctx: ToolContext, timeframe?: string): Promise<{ past: Past; market: string; cost: number; timeframe: string }> {
    const { chart } = ctx;
    if (timeframe && !/^(\d{1,4}|\d{0,2}[DWM])$/i.test(timeframe.trim())) throw new ToolError(`"${timeframe}" is not a timeframe. Use minutes (15, 60, 240) or D, W, M.`);
    const tf = (timeframe?.trim() || String(chart.market.timeframe ?? '')).toUpperCase();
    const all = await barsAt(chart, tf, CANDLES);
    const bars = chart.replay.state.active ? all : all.slice(0, -1); // the last one may still change
    if (bars.length < FEWEST) throw new ToolError(`Only ${bars.length} closed candles on ${tf}: a strategy needs at least ${FEWEST} to be tested on. Try a smaller timeframe.`);
    const market = `${chart.market.symbol} ${tf}`;
    const key = `${market} ${bars.length} ${bars[0]!.time} ${bars[bars.length - 1]!.time}`;
    if (kept?.key !== key) kept = { key, past: new Past(bars) };
    return { past: kept.past, market, cost: COSTS[typeOf(chart)] ?? 0.0005, timeframe: tf };
}

function typeOf(chart: Vela): string {
    const found = chart.data.resolve(chart.market.symbol ?? '');
    return (found && chart.data.symbols(found.provider).find((s) => s.ticker === found.ticker)?.type) || 'crypto';
}

const rulesOf = (s: Strategy): string => JSON.stringify([s.direction, s.when, s.entry, s.stop, s.target, s.target_r, s.wait, s.hold]);

function countTried(market: string, list: readonly Strategy[]): number {
    let set = tried.get(market);
    if (!set) tried.set(market, (set = new Set()));
    for (const s of list) set.add(rulesOf(s));
    return set.size;
}

const tell = (t: Tally) => (t.trades ? { trades: t.trades, won: `${Math.round((100 * t.won) / t.trades)}%`, average_r: short(t.mean) } : { trades: 0 });

function examine(s: Strategy, past: Past, cost: number, tries: number) {
    const { trades, neverEntered, open } = backtest(s, past, cost);
    const last = past.bars.length - 1;
    const regime = past.regime(last);
    const here = trades.filter((t) => t.regime === regime);
    const { verdict: judged, inKind, on } = judge(s, trades, past, cost, tries);
    const usual = anyMoment(on, s.direction, past, cost, s.hold, inKind ? regime : undefined);
    const half = trades.length >> 1;
    const plan = open && { direction: open.plan.direction, entry: num(open.plan.entry), stop: num(open.plan.stop), target: num(open.plan.target) };
    return {
        judged,
        mean: tally(on).mean,
        told: {
            verdict: judged,
            ...(!inKind ? { verdict_rests_on: 'all kinds of market: too few trades in this kind' } : {}),
            in_this_kind_of_market: tell(tally(here)),
            in_all: tell(tally(trades)),
            first_half_r: short(tally(trades.slice(0, half)).mean || 0),
            second_half_r: short(tally(trades.slice(half)).mean || 0),
            same_distances_at_any_moment_r: short(usual.mean || 0),
            ...(neverEntered ? { never_entered: neverEntered } : {}),
        },
        now: open
            ? { state: open.state, signal: isoTime(past.bars[open.signal]!.time), ...plan }
            : { state: 'no signal', missing: standing(s, past).filter((c) => !c.holds).map((c) => (c.now ? `${c.condition} (now ${num(c.now[0])} and ${num(c.now[1])})` : c.condition)) },
    };
}

const spec = ({ name, direction, when, entry, stop, target, target_r }: Strategy) => ({ name, direction, when, ...(entry ? { entry } : {}), stop, ...(target ? { target } : { target_r }) });

/** Whether picking by past results paid in this market, on the candles that came after each pick. */
function told(t: Tally) {
    if (t.trades < 20) return { ...tell(t), means: 'Too few to say whether picking by past results works in this market. Keep confidence low.' };
    const means =
        t.mean > 2 * t.error
            ? 'Strategies picked this way kept working on later candles here.'
            : t.mean > 0
              ? 'Strategies picked this way did a little better than nothing on later candles here, which luck can explain.'
              : 'Strategies picked this way lost on later candles here: a good past result says little in this market. Keep confidence low, and rest a setup on levels and structure too.';
    return { ...tell(t), means };
}

export const findStrategies: AgentTool = {
    name: 'find_strategies',
    description:
        'Which strategy fits this market now: runs 16 ready-made ones (pullbacks, breakouts, squeezes, retests, range edges, sweeps, stretched returns, momentum; long and short) over up to 3000 past candles, costs included, and ranks them by their results in the kind of market there is now. Tells for each what it is waiting for, or its setup when it has one.',
    parameters: { type: 'object', properties: { timeframe: TIMEFRAME } },
    async run(args: { timeframe?: string }, ctx) {
        const { past, market, cost, timeframe } = await pastOf(ctx, args.timeframe);
        const tries = countTried(market, PRESETS);
        const all = PRESETS.map((s) => ({ s, ...examine(s, past, cost, tries) })).sort((a, b) => BEST.indexOf(a.judged) - BEST.indexOf(b.judged) || (b.mean || -9) - (a.mean || -9));
        const good = all.filter((x) => x.judged === 'strong' || x.judged === 'some support');
        const shown = good.slice(0, 5);
        // Costly, and the same until a new candle.
        const picks = (kept!.picks ??= tally(pickedThen(PRESETS, past, cost)));
        const rest = all.filter((x) => !shown.includes(x));
        const waiting = rest.filter((x) => x.now.state !== 'no signal' && x.judged !== 'loses');
        return {
            kind_of_market: past.regime(past.bars.length - 1),
            timeframe,
            candles: past.bars.length,
            since: isoTime(past.bars[0]!.time),
            fitting: shown.map((x) => ({ idea: x.s.idea, ...spec(x.s), ...x.told, now: x.now })),
            ...(waiting.length ? { have_a_setup_without_support: waiting.map((x) => ({ name: x.s.name, verdict: x.judged, average_r: short(x.mean || 0), now: x.now })) } : {}),
            picks_checked: told(picks),
            others: rest.map((x) => `${x.s.name} ${x.s.direction}: ${x.judged}, ${Number.isFinite(x.mean) ? `${short(x.mean)}R` : 'no trades'}`),
            note: shown.length ? 'some support: better than nothing and than any moment, but luck can explain it. strong: luck is unlikely to.' : 'None of them had an edge in this kind of market. Write your own with test_strategy if you see one, or say there is no setup.',
        };
    },
};

export const testStrategy: AgentTool = {
    name: 'test_strategy',
    description: `Tests a strategy you write yourself, for what this market does and no ready-made one covers. Signals are read at a candle's close, one trade at a time, costs included. ${LANGUAGE}`,
    parameters: {
        type: 'object',
        properties: {
            name: { type: 'string', description: 'Two to four words' },
            direction: { type: 'string', enum: ['long', 'short'] },
            when: { type: 'array', minItems: 1, maxItems: 6, items: { type: 'string' }, description: 'Conditions that must all hold. Few and simple: each one added to improve the past makes the future less likely to follow it.' },
            entry: { type: 'string', description: 'A price to wait for, as a rule. Left out: the next open' },
            stop: { type: 'string', description: 'A price, as a rule: swing_low(3) - 0.5 * atr(14)' },
            target: { type: 'string', description: 'A price, as a rule. Or give target_r' },
            target_r: { type: 'number', minimum: 0.5, maximum: 10, description: 'The target as a multiple of the risk' },
            wait: { type: 'integer', minimum: 1, maximum: 50, description: 'Candles to wait for the entry. Default 10' },
            hold: { type: 'integer', minimum: 1, maximum: 200, description: 'Candles a trade may last. Default 50' },
            timeframe: TIMEFRAME,
        },
        required: ['name', 'direction', 'when', 'stop'],
    },
    async run({ timeframe, ...s }: Strategy & { timeframe?: string }, ctx) {
        const { past, market, cost, timeframe: tf } = await pastOf(ctx, timeframe);
        try {
            const before = tried.get(market)?.size ?? 0;
            const x = examine(s, past, cost, before + 1);
            const tries = countTried(market, [s]);
            const recent = backtest(s, past, cost).trades.slice(-5);
            return {
                kind_of_market: past.regime(past.bars.length - 1),
                timeframe: tf,
                candles: past.bars.length,
                ...x.told,
                now: x.now,
                last_trades: recent.map((t) => ({ signal: isoTime(past.bars[t.signal]!.time), r: short(t.r) })),
                strategies_tried_here: tries,
            };
        } catch (err) {
            if (err instanceof RuleError) throw new ToolError(err.message);
            throw err;
        }
    },
};

export const marketOutlook: AgentTool = {
    name: 'market_outlook',
    description:
        'How far the market may go: what followed the past moments that looked most like now (trend, position in the range, volatility, momentum), next to what follows any moment. Gives the range of prices to expect and the odds of touching the prices you name. Use it to place targets and stops where price can get to in time, and to weigh the paths.',
    parameters: {
        type: 'object',
        properties: {
            candles: { type: 'integer', minimum: 5, maximum: 100, description: 'How far ahead. Default 24' },
            prices: { type: 'array', maxItems: 6, items: { type: 'number' }, description: 'Your entry, target, stop or levels' },
            timeframe: TIMEFRAME,
        },
    },
    async run(args: { candles?: number; prices?: number[]; timeframe?: string }, ctx) {
        const { past, timeframe } = await pastOf(ctx, args.timeframe);
        const ahead = args.candles ?? 24;
        const { bars, book } = past;
        const last = bars[bars.length - 1]!;
        const atr = book.read('atr(14)').values[bars.length - 1]!;
        const prices = args.prices ?? [];
        const out = outlook(past, ahead, prices.map((p) => (p - last.close) / atr));
        if (!out) throw new ToolError('Too little history to compare with.');
        const share = (v: number): string => `${Math.round(v * 100)}%`;
        const odds = (o: Odds) => ({ moments: o.cases, up_first: share(o.up), down_first: share(o.down), neither: share(1 - o.up - o.down), ...(prices.length ? { touched: Object.fromEntries(prices.map((p, k) => [String(p), share(o.touched[k]!)])) } : {}) });
        const from = out.similar ?? out.any;
        const [p10, p25, p50, p75, p90] = from.end.map((e) => num(last.close + e * atr));
        return {
            timeframe,
            price: num(last.close),
            ahead: `${ahead} candles, to about ${isoTime(last.time + (ahead + 1) * timeframeToMs(timeframe))}`,
            first_means: `${num(2 * atr)} away, two average candles`,
            similar_moments: out.similar ? odds(out.similar) : 'too few to count',
            any_moment: odds(out.any),
            price_then: { rests_on: out.similar ? 'similar moments' : 'any moment', half_of_the_time_between: [p25, p75], eight_of_ten_between: [p10, p90], middle: p50 },
            note: 'Trust the ranges and the odds of touching a price: on past markets they came true as often as stated. Do not take a direction from up_first and down_first: following their lean was right about half the time.',
        };
    },
};
