import { loadedBars } from './market';
import { ToolError, type AgentTool } from './types';

/** What a run concluded, in a form that can be checked against what the market did next. */
export interface Conclusion {
    bias: 'bullish' | 'bearish' | 'neutral';
    /** 0 to 1. */
    confidence: number;
    summary: string;
    /** What would prove the analysis wrong. */
    invalidation: string;
    levels: Array<{ price: number; role: 'support' | 'resistance'; note?: string }>;
    /** How the market is traded here, and what speaks for it: chosen or made for this market. */
    strategy?: { name: string; evidence: string };
    /** What to do when the market takes the other way. */
    other_path?: { when: string; then: string };
    /** A trade idea, when there is one. Nothing is ever ordered. */
    idea?: {
        direction: 'long' | 'short';
        entry: number;
        stop: number;
        target: number;
        reason: string;
        /** Off until a candle of the chart's timeframe closes there. */
        after_close?: { side: 'above' | 'below'; price: number };
    };
}

export const finish: AgentTool = {
    name: 'finish',
    description:
        'Ends the analysis with your conclusion. Call it alone, once, when the drawings are done. A neutral bias without a trade idea is a full answer when the market gives no edge.',
    parameters: {
        type: 'object',
        properties: {
            bias: { type: 'string', enum: ['bullish', 'bearish', 'neutral'] },
            confidence: { type: 'number', minimum: 0, maximum: 1, description: '0.5 is a coin flip' },
            summary: { type: 'string', description: 'For the user, in plain words: what the market is doing, the evidence, what to watch. At most 120 words.' },
            invalidation: { type: 'string', description: 'The price or event that proves this wrong' },
            levels: {
                type: 'array',
                maxItems: 10,
                items: {
                    type: 'object',
                    properties: { price: { type: 'number' }, role: { type: 'string', enum: ['support', 'resistance'] }, note: { type: 'string' } },
                    required: ['price', 'role'],
                },
            },
            strategy: {
                type: 'object',
                description: 'The strategy that fits this market now, also when it has no setup yet. Needed with an idea.',
                properties: {
                    name: { type: 'string', description: 'As find_strategies or your test_strategy names it, without long or short, such as "breakout retest"; "levels only" when no tested strategy stands behind it' },
                    evidence: { type: 'string', description: 'One plain sentence: how it did in this kind of market, over how many trades, or that it is untested' },
                },
                required: ['name', 'evidence'],
            },
            other_path: {
                type: 'object',
                description: 'The setup for the path you think less likely',
                properties: { when: { type: 'string', description: 'What must happen, with its price' }, then: { type: 'string', description: 'What to do then: entry, stop and target in one sentence' } },
                required: ['when', 'then'],
            },
            idea: {
                type: 'object',
                description: 'Only when the evidence supports one',
                properties: {
                    direction: { type: 'string', enum: ['long', 'short'] },
                    entry: { type: 'number' },
                    stop: { type: 'number' },
                    target: { type: 'number' },
                    reason: { type: 'string' },
                    after_close: {
                        type: 'object',
                        description: 'Only when the idea waits for a candle on the chart\'s timeframe to close beyond a price first, as a breakout retest does. Without it, the idea counts as entered the first time price touches the entry.',
                        properties: { side: { type: 'string', enum: ['above', 'below'] }, price: { type: 'number' } },
                        required: ['side', 'price'],
                    },
                },
                required: ['direction', 'entry', 'stop', 'target', 'reason'],
            },
        },
        required: ['bias', 'confidence', 'summary', 'invalidation'],
    },
    run(args: Omit<Conclusion, 'levels'> & { levels?: Conclusion['levels'] | null }, ctx): Conclusion {
        const { idea } = args;
        if (idea) {
            const sign = idea.direction === 'long' ? 1 : -1;
            if ((idea.entry - idea.stop) * sign <= 0) throw new ToolError(`idea: a ${idea.direction} needs its stop ${sign > 0 ? 'below' : 'above'} the entry.`);
            if ((idea.target - idea.entry) * sign <= 0) throw new ToolError(`idea: a ${idea.direction} needs its target ${sign > 0 ? 'above' : 'below'} the entry.`);
            const agrees = args.bias === 'neutral' || (args.bias === 'bullish') === sign > 0;
            if (!agrees) throw new ToolError(`idea: a ${idea.direction} contradicts a ${args.bias} bias.`);
            if (!args.strategy) throw new ToolError('idea: say which strategy it follows, in strategy. Name it "levels only" when none was tested.');
        }
        const bars = loadedBars(ctx);
        const low = Math.min(...bars.map((b) => b.low));
        const high = Math.max(...bars.map((b) => b.high));
        const span = Math.max(high - low, high * 0.02) * 2;
        const prices = [...(args.levels ?? []).map((l) => l.price), ...(idea ? [idea.entry, idea.stop, idea.target, ...(idea.after_close ? [idea.after_close.price] : [])] : [])];
        const off = prices.find((p) => p < low - span || p > high + span);
        if (off !== undefined) throw new ToolError(`${off} is far off the chart, which spans ${low} to ${high}. Check the number.`);
        return { bias: args.bias, confidence: args.confidence, summary: args.summary, invalidation: args.invalidation, levels: args.levels ?? [], ...(args.strategy ? { strategy: args.strategy } : {}), ...(args.other_path ? { other_path: args.other_path } : {}), ...(idea ? { idea } : {}) };
    },
};
