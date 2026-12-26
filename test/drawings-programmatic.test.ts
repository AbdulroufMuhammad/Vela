import { describe, it, expect } from 'vitest';
import { TypedEventBus } from '../src/core/events/EventBus';
import type { VelaEventMap } from '../src/core/events/types';
import { DrawingController } from '../src/core/drawings/DrawingController';
import { createDrawing, drawingTypes } from '../src/core/drawings/registry';
import { DrawingsControl } from '../src/core/DrawingsControl';
import type { DrawingIntent, IDrawingsRendererPort, SerializedDrawing } from '../src/core/drawings';
import type { IChartRenderer } from '../src/core/ports/IChartRenderer';
import type { Vela } from '../src/Vela';
import { WidgetHistory } from '../src/widget/history';

/** A chart reduced to what drawings and the shell's undo timeline use, over the real controller. */
function setup() {
    let fire: (i: DrawingIntent) => void = () => undefined;
    const port = {
        setToolbar() {}, showToolbar() {}, syncDrawings() {}, setActiveTool() {}, setSelection() {}, setFavorites() {},
        setToolShortcuts() {}, setSnapMode() {}, setStayMode() {}, setMode() {}, openSettings() {},
        onDrawingIntent(cb: (i: DrawingIntent) => void) {
            fire = cb;
            return () => undefined;
        },
    } as unknown as IDrawingsRendererPort;
    const events = new TypedEventBus<VelaEventMap>();
    const renderer = { capabilities: { userDrawings: true }, userDrawingsPort: port } as unknown as IChartRenderer;
    const drawings = new DrawingsControl(new DrawingController(renderer, events, undefined));
    const chart = { drawings, on: events.on.bind(events) } as unknown as Vela;
    const shell = new WidgetHistory(() => chart);
    shell.onChart(chart);
    return { drawings, events, shell, fire: (i: DrawingIntent) => fire(i) };
}

const at = (time: number, price: number): { time: number; price: number } => ({ time, price });
const level = (price: number): { anchors: SerializedDrawing['anchors'] } => ({ anchors: [at(1000, price)] });
const prices = (d: DrawingsControl): number[] => d.all().map((x) => x.anchors[0]!.price);

describe('shell undo steps match the drawing history', () => {
    it('one Ctrl+Z takes back a batch removal, and the next one the edit before it', () => {
        const { drawings, shell } = setup();
        const ids = [1, 2, 3].map((p) => drawings.add('hline', level(p))!.id);
        drawings.removeMany(ids);
        expect(drawings.all()).toHaveLength(0);
        shell.undo();
        expect(prices(drawings)).toEqual([1, 2, 3]);
        shell.undo();
        expect(prices(drawings)).toEqual([1, 2]);
        shell.undo();
        shell.undo();
        expect(shell.canUndo).toBe(false); // no dead step is left over
    });

    it('keeps the order with a step of the shell recorded in between', () => {
        const { drawings, shell } = setup();
        const ids = [1, 2].map((p) => drawings.add('hline', level(p))!.id);
        const ran: string[] = [];
        shell.push({ undo: () => ran.push('undo indicator'), redo: () => ran.push('redo indicator') });
        drawings.updateMany(ids.map((id) => ({ id, patch: { visible: false } })));
        shell.undo();
        expect(drawings.all().every((d) => d.visible)).toBe(true);
        expect(ran).toEqual([]);
        shell.undo();
        expect(ran).toEqual(['undo indicator']);
        expect(drawings.all()).toHaveLength(2);
    });
});

describe('drawings.transaction', () => {
    it('makes adds, edits and removals one undo step, in the core and in the shell', () => {
        const { drawings, shell } = setup();
        const mine = drawings.add('hline', level(1))!.id;
        const ids = drawings.transaction(() => {
            const made = [10, 20, 30].map((p) => drawings.add('hline', level(p))!.id);
            drawings.update(made[0]!, { anchors: [at(1000, 11)] });
            drawings.remove(mine);
            return made;
        });
        expect(ids).toHaveLength(3);
        expect(prices(drawings)).toEqual([11, 20, 30]);
        shell.undo();
        expect(prices(drawings)).toEqual([1]);
        shell.redo();
        expect(prices(drawings)).toEqual([11, 20, 30]);
        shell.undo();
        shell.undo();
        expect(drawings.all()).toEqual([]);
        expect(shell.canUndo).toBe(false);
    });

    it('keeps what was drawn as one step when the function throws, and closes the step', () => {
        const { drawings } = setup();
        expect(() =>
            drawings.transaction(() => {
                drawings.add('hline', level(1));
                drawings.add('hline', level(2));
                throw new Error('stopped');
            }),
        ).toThrow('stopped');
        expect(prices(drawings)).toEqual([1, 2]);
        drawings.add('hline', level(3)); // a step of its own again
        drawings.undo();
        expect(prices(drawings)).toEqual([1, 2]);
        drawings.undo();
        expect(drawings.all()).toEqual([]);
    });

    it('records nothing when nothing changed, and ignores undo inside', () => {
        const { drawings } = setup();
        drawings.transaction(() => undefined);
        expect(drawings.canUndo()).toBe(false);
        drawings.add('hline', level(1));
        drawings.transaction(() => {
            drawings.add('hline', level(2));
            drawings.undo();
        });
        expect(prices(drawings)).toEqual([1, 2]);
        drawings.undo();
        expect(prices(drawings)).toEqual([1]);
    });

    it('calls that share a join key are one step, in the core and in the shell', () => {
        const { drawings, shell } = setup();
        drawings.add('hline', level(1));
        const steps = drawings.undoSteps;
        for (const p of [10, 20, 30]) drawings.transaction(() => drawings.add('hline', level(p)), { join: 'run-a' });
        expect(drawings.undoSteps).toBe(steps + 1);
        shell.undo();
        expect(prices(drawings)).toEqual([1]);
        shell.redo();
        expect(prices(drawings)).toEqual([1, 10, 20, 30]);
        shell.undo();
        shell.undo();
        expect(drawings.all()).toEqual([]);
        expect(shell.undo()).toBeFalsy();
    });

    it('an edit in between, another key, or an undo starts a new step', () => {
        const { drawings } = setup();
        const join = (p: number, key: string) => drawings.transaction(() => drawings.add('hline', level(p)), { join: key });
        join(10, 'a');
        drawings.add('hline', level(1)); // the user's own
        join(20, 'a');
        join(30, 'b');
        drawings.undo();
        expect(prices(drawings)).toEqual([10, 1, 20]);
        join(40, 'a');
        drawings.undo();
        expect(prices(drawings)).toEqual([10, 1, 20]);
        drawings.undo();
        expect(prices(drawings)).toEqual([10, 1]);
        drawings.undo();
        expect(prices(drawings)).toEqual([10]);
    });
});

describe('remember: false', () => {
    const LOUD = { lineColor: '#ff00ff', lineWidth: 7 };

    it('keeps the look of an added or edited drawing out of the tool settings', () => {
        const { drawings, events } = setup();
        let announced = 0;
        events.on('drawing:defaults', () => (announced += 1));
        const factory = drawings.add('hline', level(1))!.style;
        const a = drawings.add('hline', { ...level(2), style: LOUD, remember: false })!;
        expect(a.style).toMatchObject(LOUD);
        drawings.update(a.id, { style: { ...a.style, lineWidth: 9 } }, { remember: false });
        drawings.updateMany([{ id: a.id, patch: { style: { ...a.style, lineWidth: 10 } } }], { remember: false });
        expect(drawings.all().find((d) => d.id === a.id)!.style.lineWidth).toBe(10);
        expect(drawings.add('hline', level(3))!.style).toEqual(factory);
        expect(drawings.toolDefaults()).toEqual({});
        expect(announced).toBe(0);
    });

    it('is opt-in: a styled drawing still teaches its tool by default', () => {
        const { drawings } = setup();
        drawings.add('hline', { ...level(1), style: LOUD });
        expect(drawings.add('hline', level(2))!.style).toMatchObject(LOUD);
    });
});

describe('drawing origin', () => {
    const origin = { author: 'agent:analyst', run: 'r1', reason: 'Two touches' };

    it('is saved, restored, undone and redone with the drawing', () => {
        const { drawings } = setup();
        drawings.add('hline', { ...level(1), origin });
        const saved = JSON.parse(JSON.stringify(drawings.toJSON())) as unknown;
        drawings.undo();
        drawings.redo();
        expect(drawings.all()[0]!.origin).toEqual(origin);
        const other = setup().drawings;
        other.fromJSON(saved);
        expect(other.all()[0]!.origin).toEqual(origin);
    });

    it('survives an edit by hand, and is not passed to the copy a user makes', () => {
        const { drawings, fire } = setup();
        const id = drawings.add('hline', { ...level(1), origin })!.id;
        const { origin: _none, ...record } = drawings.all()[0]!;
        fire({ kind: 'edit', doc: { ...record, anchors: [at(1000, 5)] } });
        expect(drawings.all()[0]).toMatchObject({ anchors: [at(1000, 5)], origin });
        drawings.clone(id);
        expect(drawings.all().map((d) => d.origin)).toEqual([origin, undefined]);
    });

    it('leaves a drawing made by hand without the key, and drops a malformed one', () => {
        const { drawings } = setup();
        drawings.add('hline', level(1));
        drawings.add('hline', { ...level(2), origin: { run: 'r1' } as never });
        drawings.add('hline', { ...level(3), origin: { author: 'x', reason: 5, extra: 1 } as never });
        expect(drawings.all().map((d) => 'origin' in d)).toEqual([false, false, true]);
        expect(drawings.all()[2]!.origin).toEqual({ author: 'x' });
    });
});

describe('drawings.validate', () => {
    const spread = (n: number): SerializedDrawing['anchors'] => Array.from({ length: n }, (_, i) => at(1000 + i * 100, 100 + (i % 2 ? 10 : -10) * i));

    it('accepts every built-in tool with its anchors, and refuses each with one too few', () => {
        const { drawings } = setup();
        const types = drawingTypes();
        expect(types.length).toBeGreaterThan(70);
        for (const { type } of types) {
            const schema = createDrawing(type, { paneId: 'price' })!.anchorSchema();
            const n = Math.max(schema.min, schema.slots.length);
            expect(drawings.validate(type, { anchors: spread(n) }), type).toEqual([]);
            expect(drawings.validate(type, { anchors: spread(n - 1) }), type).toHaveLength(1);
        }
        expect(drawings.all()).toEqual([]); // checking draws nothing
        expect(drawings.canUndo()).toBe(false);
    });

    it('says what is wrong', () => {
        const { drawings } = setup();
        expect(drawings.validate('nope')).toEqual(['unknown drawing type "nope"']);
        expect(drawings.validate('trendline', { anchors: [at(1, 2)] })).toEqual(['needs 2 anchors (p1, p2), got 1']);
        expect(drawings.validate('hline', { anchors: spread(2) })).toEqual([expect.stringContaining('needs 1 anchor (')]);
        expect(drawings.validate('trendline', { anchors: [at(1, 2), at(NaN, 2)] })).toEqual(['anchor 2 needs a finite time and price']);
        expect(drawings.validate('trendline', { anchors: [null, { time: 1, price: '5' }] as never })).toHaveLength(2);
        expect(drawings.validate('trendline', { anchors: 'x' as never })).toEqual(['anchors must be a list of { time, price }']);
        expect(drawings.validate('trendline', { anchors: [at(1, 2), at(1, 2)] })).toEqual(['all anchors are the same point']);
    });

    it('checks a position for its three levels and their sides', () => {
        const { drawings } = setup();
        const long = [at(1000, 100), at(2000, 95), at(2000, 110)];
        expect(drawings.validate('position', { anchors: long })).toEqual([]);
        expect(drawings.validate('position', { anchors: [at(1000, 100), at(2000, 105), at(2000, 90)] })).toEqual([]); // short
        expect(drawings.validate('position', { anchors: long.slice(0, 2) })).toEqual(['needs 3 anchors (entry, stop, target), got 2']);
        expect(drawings.validate('position', { anchors: [long[0]!, at(2000, 105), long[2]!] })).toEqual([expect.stringContaining('opposite sides')]);
        expect(drawings.validate('position', { anchors: long.map((a) => ({ ...a, time: 1000 })) })).toEqual([expect.stringContaining('later than the entry')]);
    });
});
