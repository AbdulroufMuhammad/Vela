// How times and numbers travel to the model and back. Models copy a UTC date reliably and an
// epoch in milliseconds badly, so times are written as dates and both forms are read.
import type { OHLCV } from '@luxalgo/vela';
import { ToolError } from './types';

export function isoTime(ms: number): string {
    return new Date(ms).toISOString().replace(/(:00)?\.000Z$/, 'Z');
}

export function readTime(value: string, at: string): number {
    const text = value.trim();
    if (/^\d{12,14}$/.test(text)) return Number(text);
    // Without a zone a date-time would read in the machine's own; the tools speak UTC.
    const zoned = /(Z|[+-]\d{2}:?\d{2})$/i.test(text) || !text.includes('T') ? text : `${text}Z`;
    const ms = Date.parse(zoned);
    if (!Number.isFinite(ms)) throw new ToolError(`${at} "${value}" is not a time: write it as in 2026-01-31T14:00Z`);
    return ms;
}

/** Enough digits for any price, without a float's tail. */
export function num(value: number): number {
    return Number(value.toPrecision(9));
}

/** For measurements, where more than three digits only cost tokens. */
export function short(value: number): number {
    return Number(value.toPrecision(3));
}

export function barRows(bars: readonly OHLCV[]): { columns: string[]; rows: Array<Array<string | number>> } {
    return {
        columns: ['time', 'open', 'high', 'low', 'close', 'volume'],
        rows: bars.map((b) => [isoTime(b.time), num(b.open), num(b.high), num(b.low), num(b.close), num(b.volume ?? 0)]),
    };
}
