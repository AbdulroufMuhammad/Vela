// @vitest-environment jsdom
// Milestone 2.2: every tool works on a real chart, refuses what it should, and leaves the user's work alone.
import { describe, expect, it } from 'vitest';
import { createDrawing, drawingTypes } from '@luxalgo/vela/plugin';
import { analystTools } from '../src/tools';
import { isoTime } from '../src/tools/format';
import { problems } from '../src/tools/schema';
import { call, candles, chartOf, contextOf, HOUR, ok, range, refused, T0, uptrend } from './harness';

const at = (i: number, price: number) => ({ time: isoTime(T0 + i * HOUR), price });

describe('tool definitions', () => {
    it('are what a model provider accepts', () => {
        const tools = analystTools();
        expect(new Set(tools.map((t) => t.name)).size).toBe(tools.length);
        for (const t of tools) {
            expect(t.name).toMatch(/^[a-z_]{1,64}$/);
            expect(t.parameters.type).toBe('object');
            expect(t.description.length).toBeGreaterThan(20);
            for (const key of t.parameters.required ?? []) expect(Object.keys(t.parameters.properties ?? {})).toContain(key);
        }
        expect(JSON.stringify(analystTools())).toBe(JSON.stringify(tools)); // the same bytes each run, so it can be cached
    });

    it('check arguments and name the place', () => {
        const draw = analystTools().find((t) => t.name === 'draw')!.parameters;
        expect(problems(draw, { drawings: [{ type: 'nope', points: [{ price: '5' }], extra: 1 }] })).toEqual([
            'drawings[0].reason is required',
            expect.stringContaining('drawings[0].type must be one of'),
            'drawings[0].points[0].price must be a number',
            expect.stringContaining('drawings[0].extra is not a known field'),
        ]);
        expect(problems(draw, { drawings: [{ type: 'hline', points: [{ time: null, price: 5 }], reason: 'x', label: null }] })).toEqual([]);
    });
});

describe('reading', () => {
    it('get_market, get_candles, measure_market, find_swings and find_levels agree with the chart', async () => {
        const ctx = contextOf(await chartOf({ 'AAA 60': range() }));
        const last = ctx.chart.bars({ limit: 1 })[0]!;
        expect(await ok(ctx, 'get_market')).toMatchObject({ symbol: 'AAA', timeframe: '60', bars_loaded: 200, last_bar_opened: isoTime(last.time), drawings: 0 });
        const got = await ok(ctx, 'get_candles', { count: 3 });
        expect(got.rows).toHaveLength(3);
        expect(got.rows[2][0]).toBe(isoTime(last.time));
        expect(got.rows[2][4]).toBeCloseTo(last.close, 5);
        const some = await ok(ctx, 'get_candles', { from: isoTime(T0 + 5 * HOUR), to: isoTime(T0 + 7 * HOUR) });
        expect(some.rows.map((r: unknown[]) => r[0])).toEqual([5, 6, 7].map((i) => isoTime(T0 + i * HOUR)));
        expect(await ok(ctx, 'measure_market')).toMatchObject({ regime: 'range', approach: { use: expect.stringContaining('box') } });
        const swing = (await ok(ctx, 'find_swings', { count: 5 })).swings;
        expect(swing).toHaveLength(5);
        const levels = (await ok(ctx, 'find_levels')).levels;
        expect(levels.length).toBeGreaterThan(1);
        expect(await refused(ctx, 'get_candles', { from: 'yesterday' })).toContain('not a time');
        expect(await refused(ctx, 'get_candles', { from: '2030-01-01T00:00Z' })).toContain('No loaded candle');
    });

    it('reads what is drawn: a position\'s values, a line\'s price at a time', async () => {
        const ctx = contextOf(await chartOf());
        const line = await ok(ctx, 'draw', { drawings: [{ type: 'trendline', points: [at(10, 100), at(20, 110)], reason: 'x' }] });
        expect(await ok(ctx, 'read_drawing', { id: line.drawings[0].id, time: isoTime(T0 + 15 * HOUR) })).toMatchObject({ price_at_time: 105 });
        expect(await refused(ctx, 'read_drawing', { id: 'nope' })).toContain('list_drawings');
    });
});

describe('drawing', () => {
    it('places every registered type on the chart, complete and signed', async () => {
        const chart = await chartOf();
        const ctx = contextOf(chart, { limits: { drawings: 200, indicators: 6 } });
        const types = drawingTypes().map((t) => t.type);
        expect(types.length).toBeGreaterThan(70);
        for (const type of types) {
            const { min, slots } = createDrawing(type, { paneId: 'price' })!.anchorSchema();
            const n = Math.max(min, slots.length);
            const points = type === 'position' ? [at(190, 175), at(210, 170), at(210, 190)] : Array.from({ length: n }, (_, i) => at(100 + i * 8, 140 + (i % 2 ? 9 : 0) + i));
            const out = await ok(ctx, 'draw', { drawings: [{ type, points, reason: `test ${type}` }] });
            expect(out.drawings[0].id, `${type}: ${JSON.stringify(out)}`).toBeTruthy();
        }
        const all = chart.drawings.all();
        expect(all.map((d) => d.type).sort()).toEqual([...types].sort());
        for (const d of all) {
            expect(d.origin).toEqual({ author: 'agent:test', run: 'run-1', reason: `test ${d.type}` });
            expect(createDrawing(d.type, d)!.anchorProblems(), d.type).toEqual([]);
        }
        chart.drawings.undo();
        expect(chart.drawings.all()).toEqual([]); // seventy-nine calls, one undo step
        expect(chart.drawings.canUndo()).toBe(false);
        expect(chart.drawings.toolDefaults()).toEqual({});
    });

    it('draws the good ones of a call and says what is wrong with the others', async () => {
        const chart = await chartOf();
        const ctx = contextOf(chart);
        const out = await ok(ctx, 'draw', {
            drawings: [
                { type: 'hline', points: [{ price: 150 }], reason: 'level', color: '#ff0000', width: 3, label: 'Resistance' },
                { type: 'trendline', points: [at(10, 100)], reason: 'x' },
                { type: 'hline', points: [{ price: 15000 }], reason: 'x' },
                { type: 'trendline', points: [at(10, 100), { time: '2020-01-01T00:00Z', price: 100 }], reason: 'x' },
                { type: 'position', points: [at(190, 175), at(195, 180), at(195, 190)], reason: 'x' },
                { type: 'hline', points: [{ price: 150 }], reason: 'x', color: 'red; drop' },
            ],
        });
        expect(out.drawings.map((d: { error?: string }) => d.error ?? null)).toEqual([
            null,
            expect.stringContaining('needs 2 anchors'),
            expect.stringContaining('far off the chart'),
            expect.stringContaining('before the first loaded candle'),
            expect.stringContaining('opposite sides'),
            expect.stringContaining('hex color'),
        ]);
        expect(chart.drawings.all()).toHaveLength(1);
        expect(chart.drawings.all()[0]).toMatchObject({ style: { lineColor: '#ff0000', lineWidth: 3 }, text: { value: 'Resistance' } });
        expect(await refused(ctx, 'draw', { drawings: [{ type: 'hline', points: [{ price: -5000 }], reason: 'x' }] })).toContain('Nothing was drawn');
    });

    it('sets a type\'s own settings, and only real ones', async () => {
        const chart = await chartOf();
        const ctx = contextOf(chart);
        const paths = (await ok(ctx, 'describe_drawing_tool', { type: 'box' })).settings.map((s: { path: string }) => s.path);
        expect(paths).toContain('box.midline');
        const box = { type: 'box', points: [at(50, 120), at(80, 130)], reason: 'range' };
        await ok(ctx, 'draw', { drawings: [{ ...box, settings: { 'box.midline': true }, fill: '#11223344' }, { type: 'position', points: [at(190, 175), at(210, 170), at(210, 190)], reason: 'idea', settings: { accountBalance: 5000 } }] });
        const [drawn, position] = chart.drawings.all();
        expect(drawn).toMatchObject({ style: { fillColor: '#11223344' }, props: { midline: true } });
        expect(createDrawing('position', position!)).toMatchObject({ accountBalance: 5000 });
        expect(await refused(ctx, 'draw', { drawings: [{ ...box, settings: { 'box.nope': 1 } }] })).toContain('not a setting of box');
        expect(await refused(ctx, 'draw', { drawings: [{ ...box, settings: { '__proto__.polluted': true } }] })).toContain('not a setting');
        expect(({} as { polluted?: boolean }).polluted).toBeUndefined();
    });

    it('draws in an indicator\'s pane, on that indicator\'s scale', async () => {
        const chart = await chartOf();
        const ctx = contextOf(chart);
        const { id } = await ok(ctx, 'add_indicator', { type: 'rsi' });
        await ok(ctx, 'draw', { drawings: [{ type: 'trendline', points: [at(100, 60), at(150, 55)], reason: 'divergence', on_indicator: id }] });
        expect(chart.drawings.all()[0]!.paneId).not.toBe('price');
        expect(await refused(ctx, 'draw', { drawings: [{ type: 'hline', points: [{ price: 9000 }], reason: 'x', on_indicator: id }] })).toContain('far off');
    });

    it('changes and removes its own drawings and never the user\'s', async () => {
        const chart = await chartOf();
        const ctx = contextOf(chart);
        const user = chart.drawings.add('hline', { anchors: [{ time: T0 + HOUR, price: 120 }] })!.id;
        const own = (await ok(ctx, 'draw', { drawings: [{ type: 'hline', points: [{ price: 130 }], reason: 'a' }] })).drawings[0].id;
        await ok(ctx, 'update_drawing', { id: own, points: [{ price: 135 }], color: '#00ff00', reason: 'b' });
        expect(chart.drawings.all().find((d) => d.id === own)).toMatchObject({ anchors: [{ price: 135 }], style: { lineColor: '#00ff00' }, origin: { reason: 'b' } });
        expect(await refused(ctx, 'update_drawing', { id: user, points: [{ price: 1 }] })).toContain('the user\'s');
        expect(await refused(ctx, 'remove_drawings', { ids: [own, user] })).toContain('the user\'s');
        expect(chart.drawings.all()).toHaveLength(2);
        expect((await ok(ctx, 'list_drawings')).drawings.map((d: { by: string }) => d.by)).toEqual(['the user', 'you, in this run']);
        await ok(ctx, 'remove_drawings', { ids: [own] });
        expect(chart.drawings.all().map((d) => d.id)).toEqual([user]);
    });

    it('stops at the run\'s limit', async () => {
        const ctx = contextOf(await chartOf(), { limits: { drawings: 2, indicators: 1 } });
        const line = { type: 'hline', points: [{ price: 150 }], reason: 'x' };
        const out = await ok(ctx, 'draw', { drawings: [line, line, line] });
        expect(out.drawings[2].error).toContain('already has 2 drawings');
        await ok(ctx, 'add_indicator', { type: 'rsi' });
        expect(await refused(ctx, 'add_indicator', { type: 'macd' })).toContain('already added 1');
    });
});

describe('indicators', () => {
    it('finds, adds, reads, retunes and removes a built-in one', async () => {
        const chart = await chartOf();
        const ctx = contextOf(chart);
        expect((await ok(ctx, 'find_indicators', { search: 'average' })).indicators.map((i: { type: string }) => i.type)).toContain('moving-average');
        const ma = await ok(ctx, 'add_indicator', { type: 'moving-average', settings: { length: 5 } });
        expect(ma.settings.length).toBe(5);
        const closes = chart.bars({ limit: 5 }).map((b) => b.close);
        const mean = (v: number[]): number => v.reduce((a, b) => a + b, 0) / v.length;
        expect(ma.lines[0].values.at(-1)[1]).toBeCloseTo(mean(closes), 5);
        const two = await ok(ctx, 'set_indicator', { id: ma.id, settings: { length: 2 } });
        expect(two.lines[0].values.at(-1)[1]).toBeCloseTo(mean(closes.slice(-2)), 5);
        expect((await ok(ctx, 'read_indicator', { id: ma.id, count: 7 })).lines[0].values).toHaveLength(7);
        expect(await refused(ctx, 'set_indicator', { id: ma.id, settings: { length: 'long' } })).toContain('must be a number');
        expect(await refused(ctx, 'set_indicator', { id: ma.id, settings: { nope: 1 } })).toContain('not a setting');
        await ok(ctx, 'remove_indicator', { id: ma.id });
        expect(chart.indicators()).toEqual([]);
    });

    it('a wrong one leaves nothing behind, and the user\'s are read-only', async () => {
        const chart = await chartOf();
        const ctx = contextOf(chart);
        const user = chart.addNativeIndicator('rsi');
        expect(await refused(ctx, 'add_indicator', { type: 'nope' })).toContain('find_indicators');
        expect(await refused(ctx, 'add_indicator', { type: 'macd', settings: { nope: 1 } })).toContain('not a setting');
        expect(chart.indicators().map((i) => i.id)).toEqual([user.id]);
        expect(await refused(ctx, 'remove_indicator', { id: user.id })).toContain('not yours');
        expect((await ok(ctx, 'read_indicator', { id: user.id })).lines[0].values.length).toBe(20);
    });

    it('every built-in indicator can be added and answers', async () => {
        const chart = await chartOf();
        const all = (await chart.availableNativeIndicators()).filter((i) => i.supported && i.type !== 'compare');
        expect(all.length).toBeGreaterThan(80);
        const failed: string[] = [];
        for (const { type } of all) {
            const ctx = contextOf(chart);
            const out = await call(ctx, 'add_indicator', { type });
            if (!out.ok) failed.push(out.error);
            await ctx.journal.discard();
        }
        expect(failed).toEqual([]);
        expect(chart.indicators()).toEqual([]);
    }, 60_000);
});

describe('the chart', () => {
    const markets = () => ({ 'AAA 60': uptrend(), 'AAA 240': candles(120, (i) => 100 + i, 1, 4 * HOUR), 'BBB 60': range() });

    it('searches and switches markets, and refuses what does not exist', async () => {
        const chart = await chartOf(markets());
        const ctx = contextOf(chart);
        expect((await ok(ctx, 'search_symbols', { search: 'bb' })).symbols).toEqual([{ symbol: 'BBB', name: 'BBB test market' }]);
        expect(await ok(ctx, 'switch_market', { timeframe: '240' })).toMatchObject({ symbol: 'AAA', timeframe: '240', bars_loaded: 120 });
        expect(await refused(ctx, 'switch_market', { timeframe: '1 hour' })).toContain('not a timeframe');
        expect(await refused(ctx, 'switch_market', { symbol: 'ZZZ' })).toContain('not a symbol');
        expect(await refused(ctx, 'switch_market', { timeframe: '5' })).toContain('back on AAA 240');
        expect(chart.market.timeframe).toBe('240');
        await ok(ctx, 'draw', { drawings: [{ type: 'hline', points: [{ price: 150 }], reason: 'x' }] });
        expect(await refused(ctx, 'switch_market', { symbol: 'BBB' })).toContain('belong to the symbol');
    });

    it('cannot be used to see past a replay', async () => {
        const chart = await chartOf(markets());
        const ctx = contextOf(chart);
        const from = T0 + 99 * HOUR;
        await chart.replay.start({ from });
        expect((await ok(ctx, 'get_market')).last_bar_opened).toBe(isoTime(from));
        expect(await refused(ctx, 'switch_market', { symbol: 'BBB' })).toContain('during a replay');
        const out = await ok(ctx, 'switch_market', { timeframe: '240' });
        const newest = Math.max(...chart.bars().map((b) => b.time));
        expect(chart.replay.state.active).toBe(true);
        expect(newest).toBeLessThanOrEqual(from + HOUR);
        expect(out.latest.rows.at(-1)[0]).toBe(isoTime(newest));
    });

    it('changes the style and the view', async () => {
        const chart = await chartOf();
        const ctx = contextOf(chart);
        await ok(ctx, 'set_chart_style', { style: 'heikinashi' });
        expect(chart.renderer.get('priceStyle')).toBe('heikinashi');
        expect(await refused(ctx, 'set_chart_style', { style: 'nope' })).toContain('Styles:');
        await ok(ctx, 'set_view', { last_bars: 50 });
        expect(await refused(ctx, 'set_view', {})).toContain('last_bars');
    });
});

describe('finish', () => {
    const base = { bias: 'bullish', confidence: 0.6, summary: 's', invalidation: 'below 150' };
    it('takes a conclusion that holds together', async () => {
        const ctx = contextOf(await chartOf());
        const idea = { direction: 'long', entry: 178, stop: 172, target: 190, reason: 'r' };
        expect(await refused(ctx, 'finish', { ...base, idea })).toContain('which strategy');
        const plan = { strategy: { name: 'trend pullback', evidence: 'e' }, other_path: { when: 'w', then: 't' } };
        expect(await ok(ctx, 'finish', { ...base, ...plan, idea })).toEqual({ ...base, ...plan, levels: [], idea });
        expect(await refused(ctx, 'finish', { ...base, idea: { ...idea, stop: 180 } })).toContain('stop below');
        expect(await refused(ctx, 'finish', { ...base, idea: { ...idea, target: 170 } })).toContain('target above');
        expect(await refused(ctx, 'finish', { ...base, bias: 'bearish', idea })).toContain('contradicts');
        expect(await refused(ctx, 'finish', { ...base, levels: [{ price: 99999, role: 'support' }] })).toContain('far off');
        expect(await refused(ctx, 'finish', { ...base, confidence: 80 })).toContain('at most 1');
    });
});
