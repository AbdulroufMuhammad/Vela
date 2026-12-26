import { isoTime, num } from '../tools/format';
import { ToolError, type AgentTool } from '../tools/types';
import { HORIZON, likely, MOVE_ATR, stats, strategyOf, type Call, type TrackRecord } from './index';

/** Prices may have to wait for a budget; an analysis should not. */
const WAIT_MS = 15_000;
const FEW = 20;

const percent = (v: number): string => `${Math.round(v * 100)}%`;

export function recordTool(keeper: () => TrackRecord | null): AgentTool {
    return {
        name: 'track_record',
        description: 'How your earlier conclusions turned out: how often the direction was right against the confidence you gave, what the trade ideas made, and your last calls on this market.',
        parameters: { type: 'object', properties: {} },
        async run(_args, { chart }) {
            const record = keeper();
            if (!record) throw new ToolError('No track record is kept on this page.');
            const found = chart.data.resolve(chart.market.symbol ?? '');
            const here = found ? `${found.provider}:${found.ticker}` : '';
            await Promise.race([record.update(here), new Promise((r) => setTimeout(r, WAIT_MS))]);
            const calls = record.calls();
            if (calls.length === 0) return { calls: 0, note: 'This is the first one.' };
            return {
                how_scored: `Direction: price moves ${MOVE_ATR} average candles its way before it moves as far against it, within ${HORIZON} candles, so guessing gives 50%. Idea: entry first, then stop or target; r is the result in multiples of the risk.`,
                all_markets: summary(calls),
                ...byStrategy(calls),
                this_market: { symbol: here, last_calls: calls.filter((c) => c.symbol === here).slice(0, 5).map(row) },
            };
        },
    };
}

/** Which of the strategies it named made money, once there are results. */
function byStrategy(calls: readonly Call[]): object {
    const rows = [...new Set(calls.filter((c) => c.strategy).map(strategyOf))].flatMap((strategy) => {
        const s = stats(calls.filter((c) => c.strategy && strategyOf(c) === strategy));
        return s.trades ? [{ strategy, entered: s.trades, made_money: s.won, total_r: num(s.r) }] : [];
    });
    return rows.length ? { by_strategy: rows } : {};
}

function summary(calls: readonly Call[]): object {
    const s = stats(calls);
    const [low, high] = likely(s.right, s.judged);
    return {
        calls: s.calls,
        still_open: s.open,
        ...(s.judged ? { direction: { judged: s.judged, right: s.right, right_share: percent(s.right / s.judged), you_claimed: percent(s.confidence), true_share_is_likely: `${percent(low)} to ${percent(high)}`, neither_way: s.flat } } : {}),
        ...(s.trades || s.missed ? { ideas: { entered: s.trades, made_money: s.won, total_r: num(s.r), never_entered: s.missed } } : {}),
        ...(s.judged < FEW ? { note: 'Too few to judge by.' } : {}),
    };
}

function row(c: Call): object {
    return {
        made: isoTime(c.at),
        by: c.by,
        timeframe: c.timeframe,
        price: num(c.price),
        bias: c.bias,
        confidence: c.confidence,
        summary: c.summary,
        ...(c.strategy ? { strategy: strategyOf(c) } : {}),
        wrong_if: c.invalidation,
        ...(c.idea ? { idea: { direction: c.idea.direction, entry: c.idea.entry, stop: c.idea.stop, target: c.idea.target } } : {}),
        direction_result: c.bias === 'neutral' ? 'nothing claimed' : (c.result?.direction?.state ?? 'open'),
        ...(c.idea ? { idea_result: c.result?.idea ? { ...c.result.idea, ...('at' in c.result.idea ? { at: isoTime(c.result.idea.at) } : {}) } : 'waiting' } : {}),
        ...(c.replay ? { made_in_a_replay: true } : {}),
    };
}
