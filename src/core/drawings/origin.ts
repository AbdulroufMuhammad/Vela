/**
 * Who made a drawing, when it was not the user by hand: a script, an import, an analysis
 * agent. The chart stores it, saves it with the drawing, and gives it no meaning of its own.
 */
export interface DrawingOrigin {
    /** What made the drawing. The host owns the vocabulary (`'agent:analyst'`, `'import'`). */
    author: string;
    /** The batch the drawing belongs to, so everything one run drew can be found again. */
    run?: string;
    /** Why the drawing is there, in plain text. Never markup: whoever shows it escapes it. */
    reason?: string;
}

const ID_MAX = 200;
const REASON_MAX = 2000;

const text = (v: unknown, max: number): string | undefined => (typeof v === 'string' && v.trim() !== '' ? v.slice(0, max) : undefined);

/** Coerce an untrusted value into an origin; without an author there is none. */
export function sanitizeOrigin(raw: unknown): DrawingOrigin | undefined {
    if (raw == null || typeof raw !== 'object') return undefined;
    const r = raw as Record<string, unknown>;
    const author = text(r.author, ID_MAX);
    if (author === undefined) return undefined;
    const run = text(r.run, ID_MAX);
    const reason = text(r.reason, REASON_MAX);
    return { author, ...(run !== undefined ? { run } : {}), ...(reason !== undefined ? { reason } : {}) };
}
