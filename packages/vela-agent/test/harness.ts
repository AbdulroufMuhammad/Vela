// A real workspace chart (the native renderer in jsdom) over made-up candles, for tests that must
// see what the chart really does with a tool call.
import { afterEach, beforeAll } from 'vitest';
import type { DataProvider, OHLCV, Vela } from '@luxalgo/vela';

(globalThis as { CSS?: unknown }).CSS ??= { escape: (v: string) => v };
(globalThis as { ResizeObserver?: unknown }).ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
};

import { VelaWorkspace } from '../../../src/workspace';
import { RunJournal } from '../src/journal';
import { analystTools, callTool, type ToolContext, type ToolOutcome } from '../src/tools';

export const T0 = Date.UTC(2026, 0, 5);
export const HOUR = 3_600_000;

/** A repeatable noise source: the same seed draws the same market. */
export function noise(seed: number): () => number {
    let s = seed;
    return () => {
        s = (s * 1_103_515_245 + 12_345) % 2_147_483_648;
        return s / 2_147_483_648 - 0.5;
    };
}

/** Candles following `path(i)`, with wicks and noise of about `wild` in price. */
export function candles(n: number, path: (i: number) => number, wild = 1, step = HOUR, seed = 7): OHLCV[] {
    const rnd = noise(seed);
    let prev = path(0);
    return Array.from({ length: n }, (_, i) => {
        const open = prev;
        const close = path(i) + rnd() * wild;
        prev = close;
        return { time: T0 + i * step, open, high: Math.max(open, close) + (rnd() + 0.5) * wild, low: Math.min(open, close) - (rnd() + 0.5) * wild, close, volume: 100 + rnd() * 20 };
    });
}

export const uptrend = (n = 200): OHLCV[] => candles(n, (i) => 100 + i * 0.4 + Math.sin(i / 5) * 2);
export const downtrend = (n = 200): OHLCV[] => candles(n, (i) => 300 - i * 0.4 + Math.sin(i / 5) * 2);
export const range = (n = 200): OHLCV[] => candles(n, (i) => 100 + Math.sin(i / 6) * 5);

class Provider implements DataProvider {
    constructor(private readonly served: Record<string, OHLCV[]>) {}
    getBars(ticker: string, timeframe: string): Promise<OHLCV[]> {
        return Promise.resolve((this.served[`${ticker} ${timeframe}`] ?? []).map((b) => ({ ...b })));
    }
    listSymbols(): Promise<Array<{ ticker: string; description: string }>> {
        const names = new Set(Object.keys(this.served).map((k) => k.split(' ')[0]!));
        return Promise.resolve([...names].map((ticker) => ({ ticker, description: `${ticker} test market` })));
    }
}

/** jsdom lays nothing out: without a size the chart has no scale to read a line's price from. */
function sized(): void {
    for (const [key, size] of [['clientWidth', 1000], ['clientHeight', 600], ['offsetWidth', 1000], ['offsetHeight', 600]] as const) {
        Object.defineProperty(HTMLElement.prototype, key, { configurable: true, get: () => size });
    }
    HTMLElement.prototype.getBoundingClientRect = () => new DOMRect(0, 0, 1000, 600);
}

const live: VelaWorkspace[] = [];
beforeAll(() => {
    Element.prototype.animate ??= (() => ({ cancel() {}, finish() {}, addEventListener() {} })) as unknown as Element['animate'];
});
afterEach(() => {
    for (const ws of live.splice(0)) ws.destroy();
});

export async function chartOf(served: Record<string, OHLCV[]> = { 'AAA 60': uptrend() }): Promise<Vela> {
    const host = document.createElement('div');
    sized();
    document.body.append(host);
    const first = Object.keys(served)[0]!.split(' ');
    const ws = new VelaWorkspace(host, { layout: '1', symbol: first[0], timeframe: first[1], live: false, volume: false, providers: { test: () => new Provider(served) } } as never);
    live.push(ws);
    const chart = ws.cell('c1')!.chart as unknown as Vela;
    await chart.ready();
    await chart.historyComplete();
    return chart;
}

export function contextOf(chart: Vela, over: Partial<ToolContext> = {}): ToolContext {
    return { chart, journal: new RunJournal(chart, 'agent:test', 'run-1'), signal: new AbortController().signal, limits: { drawings: 40, indicators: 6 }, ...over };
}

export function call(ctx: ToolContext, name: string, args: unknown = {}): Promise<ToolOutcome> {
    return callTool(
        analystTools().find((t) => t.name === name),
        name,
        typeof args === 'string' ? args : JSON.stringify(args),
        ctx,
    );
}

/** The value of a call that must work. */
export async function ok(ctx: ToolContext, name: string, args: unknown = {}): Promise<any> {
    const out = await call(ctx, name, args);
    if (!out.ok) throw new Error(`${name}: ${out.error}`);
    return out.value;
}

/** The error of a call that must be refused. */
export async function refused(ctx: ToolContext, name: string, args: unknown = {}): Promise<string> {
    const out = await call(ctx, name, args);
    if (out.ok) throw new Error(`${name} was not refused: ${JSON.stringify(out.value)}`);
    return out.error;
}
