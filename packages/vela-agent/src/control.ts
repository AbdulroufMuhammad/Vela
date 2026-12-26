// The chart in the hands of an agent that has its own loop, Claude for one: the analyst's tools, a
// picture of the chart, and a journal that takes back what the agent did.
import type { Vela } from '@luxalgo/vela';
import { ANALYST, RunJournal } from './journal';
import { analyzing, type RunEvent } from './run';
import { analystTools, callTool, ToolError, type AgentTool, type ToolOutcome } from './tools';
import type { ToolSpec } from './models/types';
import type { TrackRecord } from './record';
import { recordTool } from './record/tool';
import type { Conclusion } from './tools';

export interface ControlHost {
    /** The chart to work on now, or null while there is none. */
    chart(): Vela | null;
    /** Why the agent may not change the chart now, or null when it may. */
    busy?(): string | null;
    /** Where conclusions are kept and scored later, and whose they are. */
    record?: { keeper: TrackRecord; by(): string };
    /** Each call and its result, for the host to show. */
    onEvent?(event: Extract<RunEvent, { type: 'call' | 'result' }>): void;
}

/** What the agent changes from `begin()` to the next one. */
export interface Turn {
    /** Drawings it placed that are still there, and other changes to the chart. */
    changes(): number;
    /** Put the chart back as it was before the turn. The user's work stays. */
    discard(): Promise<void>;
}

const LIMITS = { drawings: 200, indicators: 20 };

export class ChartControl {
    readonly tools: ReadonlyMap<string, AgentTool>;
    private journal: RunJournal | null = null;
    private sessions = 0;
    private calls = 0;

    constructor(private readonly host: ControlHost) {
        this.tools = new Map([...analystTools(), ...this.ownTools()].map((t) => [t.name, t]));
    }

    specs(): ToolSpec[] {
        return [...this.tools.values()].map(({ name, description, parameters }) => ({ name, description, parameters }));
    }

    /** Run one call. Never rejects. */
    async call(name: string, json: string): Promise<ToolOutcome> {
        const id = `c${(this.calls += 1)}`;
        this.host.onEvent?.({ type: 'call', id, name, args: json });
        const out = await this.run(name, json);
        if (out.ok && name === 'finish') this.host.record?.keeper.add(out.value as Conclusion, this.host.record.by());
        const text = out.ok ? (isImage(out.value) ? '(image)' : (JSON.stringify(out.value) ?? 'null')) : JSON.stringify({ error: out.error });
        this.host.onEvent?.({ type: 'result', id, name, ok: out.ok, text });
        return out;
    }

    private async run(name: string, json: string): Promise<ToolOutcome> {
        const chart = this.host.chart();
        if (!chart) return { ok: false, error: 'The page has no chart yet. Try again in a moment.' };
        const tool = this.tools.get(name);
        // Two agents drawing and switching markets at once would each work from what the other undid.
        const busy = this.host.busy?.() ?? (analyzing(chart) ? 'An analysis is running on this chart. Try again when it is done.' : null);
        if (tool?.writes && busy) return { ok: false, error: busy };
        return callTool(tool, name, json, { chart, journal: this.journalOf(chart), signal: new AbortController().signal, limits: LIMITS });
    }

    /** Start a new turn: the changes from here on are taken back together, apart from earlier ones. */
    begin(): Turn {
        this.journal = null;
        const chart = this.host.chart();
        const journal = chart && this.journalOf(chart);
        return { changes: () => journal?.changes ?? 0, discard: () => journal?.discard() ?? Promise.resolve() };
    }

    private journalOf(chart: Vela): RunJournal {
        if (this.journal?.chart !== chart) this.journal = new RunJournal(chart, ANALYST, `control-${Date.now().toString(36)}-${(this.sessions += 1)}`);
        return this.journal;
    }

    private ownTools(): AgentTool[] {
        return [
            recordTool(() => this.host.record?.keeper ?? null),
            {
                name: 'screenshot',
                description: 'A picture of the chart as the user sees it. Look at it after drawing, to check that the result reads well.',
                parameters: { type: 'object', properties: {} },
                run(_args, { chart }) {
                    const image = chart.renderer.screenshot();
                    if (!image) throw new ToolError('This chart cannot be pictured.');
                    return { image };
                },
            },
            {
                name: 'discard_changes',
                description: "Takes back everything your calls did to the chart since the last keep_changes. The user's work stays.",
                writes: true,
                parameters: { type: 'object', properties: {} },
                run: async (_args, { journal }) => {
                    await journal.discard();
                    this.journal = null;
                    return { discarded: true };
                },
            },
            {
                name: 'keep_changes',
                description: 'Accepts what your calls did so far: a later discard_changes takes back only what comes after.',
                writes: true,
                parameters: { type: 'object', properties: {} },
                run: () => {
                    this.journal = null;
                    return { kept: true };
                },
            },
        ];
    }
}

/** A tool's answer that is a picture, as a `data:` URL. */
export function isImage(value: unknown): value is { image: string } {
    return typeof value === 'object' && value !== null && typeof (value as { image?: unknown }).image === 'string';
}
