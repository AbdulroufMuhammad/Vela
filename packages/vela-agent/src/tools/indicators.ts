// Indicators are the chart's own built-in ones, computed by Vela itself. No script runs.
import type { IndicatorHandle, InputValue } from '@luxalgo/vela';
import { isoTime, num } from './format';
import { ToolError, type AgentTool, type ToolContext } from './types';

const READY_MS = 8_000;

export const findIndicators: AgentTool = {
    name: 'find_indicators',
    description: 'The indicators that can be added to this market, by type. Search by a word of the name, or leave it out for the whole list.',
    parameters: { type: 'object', properties: { search: { type: 'string', description: 'For example: average, momentum, volume' } } },
    async run(args: { search?: string }, { chart }) {
        const words = (args.search ?? '').toLowerCase().split(/\s+/).filter(Boolean);
        const all = (await chart.availableNativeIndicators()).filter((i) => i.supported);
        const hits = all.filter((i) => words.every((w) => `${i.type} ${i.title}`.toLowerCase().includes(w)));
        if (hits.length === 0) throw new ToolError(`No indicator matches "${args.search}". Try one shorter word.`);
        return { indicators: hits.map((i) => ({ type: i.type, title: i.title })) };
    },
};

const INPUTS = { type: 'object', additionalProperties: true, description: 'Settings by key, e.g. {"length": 21}. Left out: the defaults.' } as const;

export const addIndicator: AgentTool = {
    name: 'add_indicator',
    description: 'Adds a built-in indicator to the chart and returns its id, settings and latest values.',
    writes: true,
    parameters: {
        type: 'object',
        properties: { type: { type: 'string', description: 'A type from find_indicators, e.g. rsi, macd, moving-average, bollinger-bands' }, settings: INPUTS },
        required: ['type'],
    },
    async run(args: { type: string; settings?: Record<string, InputValue> }, ctx) {
        const { chart, journal, limits } = ctx;
        const info = (await chart.availableNativeIndicators()).find((i) => i.type === args.type);
        if (!info) throw new ToolError(`There is no indicator type "${args.type}". Look it up with find_indicators.`);
        if (!info.supported) throw new ToolError(`${info.title} needs data this market does not have.`);
        const present = new Set(chart.indicators().map((i) => i.id));
        if (info.present && !info.multiInstance) {
            const there = chart.indicators().find((i) => i.nativeType === args.type);
            throw new ToolError(`${info.title} is already on the chart${there ? ` as "${there.id}"` : ''}: read it with read_indicator.`);
        }
        if (journal.indicators.size >= limits.indicators) throw new ToolError(`This run already added ${limits.indicators} indicators, the most it may. Remove one first.`);
        const handle = chart.addNativeIndicator(args.type);
        if (!present.has(handle.id)) journal.indicators.add(handle.id);
        try {
            if (args.settings) applyInputs(handle, args.settings);
            await computed(handle, ctx);
        } catch (err) {
            handle.remove();
            journal.indicators.delete(handle.id);
            throw err;
        }
        return describe(handle, 5);
    },
};

export const readIndicator: AgentTool = {
    name: 'read_indicator',
    description: 'The values of an indicator on the chart, oldest first, with its settings.',
    parameters: {
        type: 'object',
        properties: { id: { type: 'string', description: 'From add_indicator or get_market' }, count: { type: 'integer', minimum: 1, maximum: 200, description: 'Newest values of each line. Default 20.' } },
        required: ['id'],
    },
    run(args: { id: string; count?: number }, ctx) {
        const handle = find(ctx, args.id);
        if (!handle.visible) throw new ToolError(`${handle.title} is hidden, so it has no values.`);
        return describe(handle, args.count ?? 20);
    },
};

export const setIndicator: AgentTool = {
    name: 'set_indicator',
    description: 'Changes the settings of an indicator this run added, or hides or shows it.',
    writes: true,
    parameters: { type: 'object', properties: { id: { type: 'string' }, settings: INPUTS, visible: { type: 'boolean' } }, required: ['id'] },
    async run(args: { id: string; settings?: Record<string, InputValue>; visible?: boolean }, ctx) {
        const handle = findMine(ctx, args.id);
        if (args.settings) applyInputs(handle, args.settings);
        if (args.visible !== undefined) handle.setVisible(args.visible);
        if (handle.visible) await computed(handle, ctx);
        return handle.visible ? describe(handle, 5) : { id: handle.id, visible: false };
    },
};

export const removeIndicator: AgentTool = {
    name: 'remove_indicator',
    description: 'Removes an indicator this run added.',
    writes: true,
    parameters: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] },
    run(args: { id: string }, ctx) {
        findMine(ctx, args.id).remove();
        ctx.journal.indicators.delete(args.id);
        return { removed: args.id };
    },
};

function find({ chart }: ToolContext, id: string): IndicatorHandle {
    const all = chart.indicators();
    const handle = all.find((i) => i.id === id);
    if (handle) return handle;
    throw new ToolError(`No indicator has the id "${id}". On the chart: ${all.map((i) => `${i.id} (${i.title})`).join(', ') || 'none'}.`);
}

function findMine(ctx: ToolContext, id: string): IndicatorHandle {
    const handle = find(ctx, id);
    if (!ctx.journal.indicators.has(id)) throw new ToolError(`${handle.title} was not added by this run, so it is not yours to change.`);
    return handle;
}

function applyInputs(handle: IndicatorHandle, values: Record<string, InputValue>): void {
    const wrong: string[] = [];
    for (const [key, value] of Object.entries(values)) {
        const input = handle.inputs.find((i) => i.key === key);
        if (!input) {
            wrong.push(`"${key}" is not a setting`);
            continue;
        }
        const wants = typeof input.defval;
        if (typeof value !== wants) wrong.push(`${key} must be a ${wants}`);
        else if (input.options?.length && !(input.options as readonly InputValue[]).includes(value)) wrong.push(`${key} must be one of: ${input.options.join(', ')}`);
        else if (typeof value === 'number' && ((input.min !== undefined && value < input.min) || (input.max !== undefined && value > input.max)))
            wrong.push(`${key} must be between ${input.min ?? 'any'} and ${input.max ?? 'any'}`);
    }
    if (wrong.length) throw new ToolError(`${wrong.join('; ')}. Settings of ${handle.title}: ${JSON.stringify(handle.inputValues())}`);
    handle.setInputs(values);
}

/** Resolves once the indicator has values, or is known to draw none. */
async function computed(handle: IndicatorHandle, { chart, signal }: ToolContext): Promise<void> {
    let failed: Error | null = null;
    const off = handle.on('error', ({ error }) => (failed = error));
    try {
        const until = Date.now() + READY_MS;
        // Settings and history chunks each start another pass: one turn of the event loop first
        // lets a synchronous pass land, so stale values are not read as the new ones.
        do {
            await new Promise((r) => setTimeout(r, 25));
            if (failed) throw new ToolError(`${handle.title} failed: ${(failed as Error).message}`);
            if (signal.aborted || !chart.indicators().some((i) => i.id === handle.id)) return;
            if (handle.series({ limit: 1 }).some((s) => s.points.length > 0)) return;
        } while (Date.now() < until && !NO_PLOTS.has(handle.nativeType ?? ''));
    } finally {
        off();
    }
}

/** Built-in types painted as a layer, with no lines to wait for. */
const NO_PLOTS: ReadonlySet<string> = new Set(['volume', 'vpvr']);

function describe(handle: IndicatorHandle, count: number): unknown {
    const plots = handle.series({ limit: count });
    return {
        id: handle.id,
        title: handle.title,
        settings: handle.inputValues(),
        ...(plots.length
            ? { lines: plots.map((p) => ({ name: p.title, values: p.points.map((v) => [isoTime(v.time), v.value === null ? null : num(v.value)]) })) }
            : { note: 'It draws on the chart but has no line values to read.' }),
    };
}
