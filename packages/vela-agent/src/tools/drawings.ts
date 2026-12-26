import type { Drawing, DrawingPoint, SerializedDrawing, SettingsField } from '@luxalgo/vela';
import { createDrawing, drawingTypes, type DrawingTypeKey } from '@luxalgo/vela/plugin';
import { isoTime, num, readTime } from './format';
import { loadedBars } from './market';
import type { JsonSchema } from './schema';
import { ToolError, type AgentTool, type ToolContext } from './types';

/** How far past the last candle a drawing may reach. */
const BARS_AHEAD = 300;

interface PointArg {
    time?: string;
    price?: number;
}

interface LookArgs {
    label?: string;
    color?: string;
    fill?: string;
    width?: number;
    line_style?: 'solid' | 'dashed' | 'dotted';
    extend?: 'left' | 'right' | 'both' | 'none';
    settings?: Record<string, unknown>;
}

interface DrawArg extends LookArgs {
    type: string;
    points: PointArg[];
    reason: string;
    on_indicator?: string;
}

const POINTS: JsonSchema = {
    type: 'array',
    minItems: 1,
    maxItems: 512,
    description: 'The anchor points, in the order the type names them. Take times and prices from candles, swings and levels.',
    items: {
        type: 'object',
        properties: { time: { type: 'string', description: 'UTC, e.g. 2026-01-31T14:00Z' }, price: { type: 'number' } },
    },
};

const LOOK: Record<string, JsonSchema> = {
    label: { type: 'string', description: 'A few words shown on the drawing' },
    color: { type: 'string', description: 'Hex color, e.g. #26a69a' },
    fill: { type: 'string', description: 'Hex color with alpha for an area, e.g. #26a69a33' },
    width: { type: 'integer', minimum: 1, maximum: 10 },
    line_style: { type: 'string', enum: ['solid', 'dashed', 'dotted'] },
    extend: { type: 'string', enum: ['left', 'right', 'both', 'none'], description: 'Trend lines only: run the line on to the chart edge' },
    settings: { type: 'object', additionalProperties: true, description: 'The type\'s own settings by path, from describe_drawing_tool' },
};

/** Every registered type with its points, one line per group: `lines: trendline(p1, p2), hline(p)`. */
function catalog(): string {
    const groups = new Map<string, string[]>();
    for (const { type, group } of drawingTypes()) {
        const schema = createDrawing(type, { paneId: 'price' })?.anchorSchema();
        if (!schema) continue;
        const points = schema.slots.map((s) => s.role).join(', ') || `${schema.min} or more points`;
        groups.set(group, [...(groups.get(group) ?? []), `${type}(${points})`]);
    }
    return [...groups].map(([group, types]) => `${group}: ${types.join(', ')}`).join('\n');
}

/** Built per run: the list of types is whatever is registered then, a host's own tools included. */
export function drawTool(): AgentTool {
    return {
        name: 'draw',
        description:
            'Draws on the chart. Send several drawings in one call. Each one is checked first; a wrong one is refused with the reason and the others are still drawn. '
            + 'A vertical line needs only a time, a horizontal line only a price. A position takes entry, stop and target.\n'
            + `Types and their points:\n${catalog()}`,
        writes: true,
        parameters: {
            type: 'object',
            properties: {
                drawings: {
                    type: 'array',
                    minItems: 1,
                    maxItems: 12,
                    items: {
                        type: 'object',
                        properties: {
                            type: { type: 'string', enum: drawingTypes().map((t) => t.type) },
                            points: POINTS,
                            reason: { type: 'string', description: 'Why it is there, with the evidence. The user can read it.' },
                            on_indicator: { type: 'string', description: 'Indicator id, to draw in its pane (a divergence line on RSI). Prices are then its values.' },
                            ...LOOK,
                        },
                        required: ['type', 'points', 'reason'],
                    },
                },
            },
            required: ['drawings'],
        },
        run(args: { drawings: DrawArg[] }, ctx) {
            const { chart, journal, limits } = ctx;
            if (!chart.drawings.supported) throw new ToolError('This chart cannot show drawings.');
            const results = journal.edit(() =>
                args.drawings.map((arg, i) => {
                    if (journal.drawings.size >= limits.drawings) return { index: i, error: `This run already has ${limits.drawings} drawings, the most it may. Remove some first.` };
                    try {
                        const built = build(arg, ctx);
                        const { anchors, style, text, props } = built.serialize();
                        const made = chart.drawings.add(built.type, { paneId: built.paneId, anchors, style, text, props, remember: false, origin: journal.origin(arg.reason) });
                        if (!made) return { index: i, error: `The chart refused a ${arg.type}.` };
                        journal.drawings.add(made.id);
                        return { index: i, id: made.id, ...readout(ctx, made.id) };
                    } catch (err) {
                        if (err instanceof ToolError) return { index: i, error: err.message };
                        throw err;
                    }
                }),
            );
            if (results.every((r) => 'error' in r)) throw new ToolError(`Nothing was drawn. ${results.map((r) => `drawings[${r.index}]: ${(r as { error: string }).error}`).join(' ')}`);
            const crowded = crowding(ctx);
            return { drawings: results, ...(crowded.length ? { hard_to_read: crowded } : {}) };
        },
    };
}

export const describeDrawingTool: AgentTool = {
    name: 'describe_drawing_tool',
    description: 'The points a drawing type takes and every setting it has, with the allowed values.',
    parameters: { type: 'object', properties: { type: { type: 'string' } }, required: ['type'] },
    run(args: { type: string }) {
        const d = blank(args.type, 'price');
        const { min, max, slots } = d.anchorSchema();
        return {
            type: args.type,
            points: slots.length ? slots.map((s) => s.role) : `${min} to ${max}`,
            settings: editable(d).map((f) => ({
                path: f.path,
                kind: f.kind,
                ...(f.options ? { options: f.options.map((o) => o.value) } : {}),
                ...(f.min !== undefined ? { min: f.min } : {}),
                ...(f.max !== undefined ? { max: f.max } : {}),
            })),
        };
    },
};

export const listDrawings: AgentTool = {
    name: 'list_drawings',
    description: 'The drawings on the chart: yours and the user\'s, with their points.',
    parameters: { type: 'object', properties: {} },
    run(_args, { chart, journal }) {
        return {
            drawings: chart.drawings.all().map((d) => ({
                id: d.id,
                type: d.type,
                by: d.origin?.author === journal.author ? (d.origin.run === journal.run ? 'you, in this run' : 'you, earlier') : 'the user',
                points: d.anchors.slice(0, 8).map((a) => ({ time: isoTime(a.time), price: num(a.price) })),
                ...(d.text?.value ? { label: d.text.value } : {}),
                ...(d.origin?.reason ? { reason: d.origin.reason } : {}),
            })),
        };
    },
};

export const readDrawing: AgentTool = {
    name: 'read_drawing',
    description: 'What a drawing measures (a profile\'s point of control, a position\'s risk and reward, a regression) and the price a line passes at a given time.',
    parameters: { type: 'object', properties: { id: { type: 'string' }, time: { type: 'string', description: 'UTC. Default: the last candle.' } }, required: ['id'] },
    run(args: { id: string; time?: string }, ctx) {
        if (!ctx.chart.drawings.all().some((d) => d.id === args.id)) throw new ToolError(`No drawing has the id "${args.id}". See list_drawings.`);
        const bars = loadedBars(ctx);
        const time = args.time ? readTime(args.time, 'time') : bars[bars.length - 1]!.time;
        const price = ctx.chart.drawings.valueAt(args.id, time);
        return { id: args.id, time: isoTime(time), price_at_time: price === null ? null : num(price), ...readout(ctx, args.id) };
    },
};

export const updateDrawing: AgentTool = {
    name: 'update_drawing',
    description: 'Moves or restyles one of your drawings. Fields left out stay as they are.',
    writes: true,
    parameters: { type: 'object', properties: { id: { type: 'string' }, points: POINTS, reason: { type: 'string' }, ...LOOK }, required: ['id'] },
    run(args: { id: string; points?: PointArg[]; reason?: string } & LookArgs, ctx) {
        const { chart, journal } = ctx;
        const doc = mine(ctx, args.id);
        const d = createDrawing(doc.type, doc);
        if (!d) throw new ToolError(`Nothing on this page can edit a ${doc.type}.`);
        if (args.points) d.anchors = points(d, args.points, ctx);
        applyLook(d, args);
        check(d);
        const { anchors, style, text, props } = d.serialize();
        journal.remember(doc);
        journal.edit(() =>
            chart.drawings.update(args.id, { anchors, style, text, props, ...(args.reason ? { origin: { ...doc.origin!, reason: args.reason } } : {}) }, { remember: false }),
        );
        return { id: args.id, ...readout(ctx, args.id) };
    },
};

export const removeDrawings: AgentTool = {
    name: 'remove_drawings',
    description: 'Removes drawings of yours.',
    writes: true,
    parameters: { type: 'object', properties: { ids: { type: 'array', minItems: 1, items: { type: 'string' } } }, required: ['ids'] },
    run(args: { ids: string[] }, ctx) {
        const docs = args.ids.map((id) => mine(ctx, id));
        for (const doc of docs) ctx.journal.remember(doc);
        ctx.journal.edit(() => ctx.chart.drawings.removeMany(args.ids));
        for (const id of args.ids) ctx.journal.drawings.delete(id);
        return { removed: args.ids };
    },
};

/** What will read badly on the chart as the user sees it now: worth fixing before going on. */
function crowding({ chart, journal }: ToolContext): string[] {
    const view = chart.getVisibleRange();
    const bars = view ? chart.bars({ from: view.from, to: view.to }) : [];
    if (!view || bars.length < 2) return [];
    const span = Math.max(...bars.map((b) => b.high)) - Math.min(...bars.map((b) => b.low));
    const width = view.to - view.from;
    const mine = chart.drawings.all().filter((d) => d.paneId === 'price' && d.origin?.author === journal.author);
    const out: string[] = [];
    // Labels of level lines all sit at the chart's right edge, so only their prices keep them apart.
    const lines = mine.filter((d) => d.type === 'hline').sort((a, b) => a.anchors[0]!.price - b.anchors[0]!.price);
    lines.slice(1).forEach((b, i) => {
        const a = lines[i]!;
        if (b.anchors[0]!.price - a.anchors[0]!.price < span * 0.04) out.push(`${a.id} and ${b.id} are level lines so close that their labels overlap: draw one zone (box) instead.`);
    });
    for (const d of mine) {
        if (!d.type.startsWith('fib')) continue;
        const times = d.anchors.map((a) => a.time);
        const prices = d.anchors.map((a) => a.price);
        if (Math.max(...times) - Math.min(...times) < width * 0.08 || Math.max(...prices) - Math.min(...prices) < span * 0.3) {
            out.push(`${d.id} is a Fibonacci tool on a leg so small that its labels cover the candles: use the last major leg, or remove it.`);
        }
    }
    if (mine.length > 10) out.push(`You have ${mine.length} drawings on the chart. Keep the ones the conclusion rests on and remove the rest.`);
    return out;
}

function mine({ journal }: ToolContext, id: string): SerializedDrawing {
    const doc = journal.owned(id);
    if (doc === 'missing') throw new ToolError(`No drawing has the id "${id}". See list_drawings.`);
    if (doc === 'foreign') throw new ToolError(`Drawing "${id}" is the user's: read it, but leave it as it is.`);
    return doc;
}

function readout({ chart }: ToolContext, id: string): { values?: Record<string, string> } {
    const rows = chart.drawings.readout(id);
    if (rows.length === 0) return {};
    return { values: Object.fromEntries(rows.map((r) => [chart.i18n.t(r.label), r.value])) };
}

function blank(type: string, paneId: string): Drawing {
    const d = createDrawing(type as DrawingTypeKey, { paneId });
    if (!d) throw new ToolError(`There is no drawing type "${type}".`);
    return d;
}

function build(arg: DrawArg, ctx: ToolContext): Drawing {
    let paneId = 'price';
    if (arg.on_indicator) {
        const pane = ctx.chart.panes.list().find((p) => p.indicators.some((i) => i.id === arg.on_indicator));
        if (!pane) throw new ToolError(`No indicator has the id "${arg.on_indicator}".`);
        paneId = pane.id;
    }
    const d = blank(arg.type, paneId);
    d.anchors = points(d, arg.points, ctx);
    applyLook(d, arg);
    check(d);
    return d;
}

function check(d: Drawing): void {
    const wrong = d.anchorProblems();
    if (wrong.length) throw new ToolError(`${d.type}: ${wrong.join('; ')}.`);
}

function points(d: Drawing, args: readonly PointArg[], ctx: ToolContext): DrawingPoint[] {
    const bars = loadedBars(ctx);
    const first = bars[0]!;
    const last = bars[bars.length - 1]!;
    const step = bars.length > 1 ? (last.time - first.time) / (bars.length - 1) : 60_000;
    const range = priceRange(d.paneId, ctx);
    const { slots } = d.anchorSchema();
    return args.map((p, i) => {
        const at = `point ${i + 1}`;
        const free = slots[i]?.free ?? 'both';
        if (p.time === undefined && free !== 'y') throw new ToolError(`${d.type}: ${at} needs a time.`);
        if (p.price === undefined && free !== 'x') throw new ToolError(`${d.type}: ${at} needs a price.`);
        let time = p.time === undefined ? last.time : readTime(p.time, `${at} time`);
        if (time < first.time) throw new ToolError(`${at} is before the first loaded candle, ${isoTime(first.time)}.`);
        if (time > last.time + step * BARS_AHEAD) throw new ToolError(`${at} is more than ${BARS_AHEAD} candles past the last one, ${isoTime(last.time)}.`);
        // Between two candles the point belongs to the one that was open.
        if (time < last.time) time = bars.reduce((best, b) => (b.time <= time ? b.time : best), first.time);
        const price = p.price ?? last.close;
        if (range && (price < range.min || price > range.max)) {
            throw new ToolError(`${at} price ${price} is far off the chart, which spans ${num(range.low)} to ${num(range.high)}. Check the number.`);
        }
        return { time, price };
    });
}

/** The prices a drawing may use: the pane's own span and twice that beyond it on both sides. */
function priceRange(paneId: string, ctx: ToolContext): { min: number; max: number; low: number; high: number } | null {
    let low = Infinity;
    let high = -Infinity;
    if (paneId === 'price') {
        for (const b of loadedBars(ctx)) {
            low = Math.min(low, b.low);
            high = Math.max(high, b.high);
        }
    } else {
        const ids = new Set(ctx.chart.panes.list().find((p) => p.id === paneId)?.indicators.map((i) => i.id));
        for (const h of ctx.chart.indicators()) {
            if (!ids.has(h.id)) continue;
            for (const s of h.series()) {
                for (const { value } of s.points) {
                    if (value === null) continue;
                    low = Math.min(low, value);
                    high = Math.max(high, value);
                }
            }
        }
    }
    if (!(high >= low)) return null;
    const span = Math.max(high - low, Math.abs(high) * 0.02);
    return { min: low - span * 2, max: high + span * 2, low, high };
}

function editable(d: Drawing): SettingsField[] {
    return d.schema().fields.filter((f) => f.kind !== 'readout');
}

function applyLook(d: Drawing, look: LookArgs): void {
    const values: Record<string, unknown> = { ...look.settings };
    if (look.color !== undefined) values['style.lineColor'] = look.color;
    if (look.fill !== undefined) values['style.fillColor'] = look.fill;
    if (look.width !== undefined) values['style.lineWidth'] = look.width;
    if (look.line_style !== undefined) values['style.lineStyle'] = look.line_style;
    if (look.label !== undefined) values['text.value'] = look.label;
    if (look.extend !== undefined) {
        values['style.extendLeft'] = look.extend === 'left' || look.extend === 'both';
        values['style.extendRight'] = look.extend === 'right' || look.extend === 'both';
    }
    const fields = new Map(editable(d).map((f) => [f.path, f]));
    const wrong: string[] = [];
    for (const [path, value] of Object.entries(values)) {
        const field = fields.get(path);
        // The shared look fields are offered for every type: one a type lacks is left out, not an error.
        if (!field) {
            if (look.settings && path in look.settings) wrong.push(`"${path}" is not a setting of ${d.type}`);
            continue;
        }
        const problem = misfit(field, value);
        if (problem) wrong.push(`${path} ${problem}`);
        else assign(d, path, value);
    }
    if (wrong.length) throw new ToolError(`${wrong.join('; ')}. describe_drawing_tool lists the settings.`);
}

function misfit(f: SettingsField, value: unknown): string | null {
    switch (f.kind) {
        case 'boolean':
            return typeof value === 'boolean' ? null : 'must be true or false';
        case 'number':
        case 'opacity':
            if (typeof value !== 'number' || !Number.isFinite(value)) return 'must be a number';
            return (f.min !== undefined && value < f.min) || (f.max !== undefined && value > f.max) ? `must be between ${f.min ?? 'any'} and ${f.max ?? 'any'}` : null;
        case 'color':
            return typeof value === 'string' && /^#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.test(value) ? null : 'must be a hex color such as #26a69a';
        case 'select':
        case 'lineStyle': {
            const allowed = f.options?.map((o) => o.value) ?? ['solid', 'dashed', 'dotted'];
            return allowed.includes(value as string) ? null : `must be one of: ${allowed.join(', ')}`;
        }
        case 'text':
            return typeof value === 'string' && value.length <= 200 ? null : 'must be text of at most 200 characters';
        default:
            return 'cannot be set';
    }
}

function assign(d: Drawing, path: string, value: unknown): void {
    const keys = path.split('.');
    if (keys[0] === 'text' && !d.text) d.text = { value: '', size: 'small', hAlign: 'right', vAlign: 'top' };
    let at = d as unknown as Record<string, unknown>;
    for (const key of keys.slice(0, -1)) {
        if (typeof at[key] !== 'object' || at[key] === null) at[key] = {};
        at = at[key] as Record<string, unknown>;
    }
    at[keys[keys.length - 1]!] = value;
}
