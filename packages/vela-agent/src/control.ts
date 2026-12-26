// The chart in the hands of an agent that has its own loop, Claude Code for one: the analyst's
// tools, a picture of the chart, and the analyst itself to start, follow and stop.
import type { Vela } from '@luxalgo/vela';
import { ANALYST, RunJournal } from './journal';
import { analyzing, type AnalysisRun, type RunEvent } from './run';
import { analystTools, callTool, ToolError, type AgentTool, type ToolOutcome } from './tools';
import type { ToolSpec } from './models/types';

export interface ControlHost {
    /** The chart to work on now, or null while there is none. */
    chart(): Vela | null;
    /** Start the analyst, the way the host's own button does. */
    analyze(task: string | undefined): AnalysisRun;
    /** The analysis started last, by the host or from here. */
    analysis(): AnalysisRun | null;
    /** Each call and its result, for the host to show. */
    onEvent?(event: Extract<RunEvent, { type: 'call' | 'result' }>): void;
    /** How long a call may wait for an analysis to end, in ms: under the caller's own time limit. */
    waitMs?: number;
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
        const text = out.ok ? (isImage(out.value) ? '(image)' : (JSON.stringify(out.value) ?? 'null')) : JSON.stringify({ error: out.error });
        this.host.onEvent?.({ type: 'result', id, name, ok: out.ok, text });
        return out;
    }

    private async run(name: string, json: string): Promise<ToolOutcome> {
        const chart = this.host.chart();
        if (!chart) return { ok: false, error: 'The page has no chart yet. Try again in a moment.' };
        const tool = this.tools.get(name);
        // Two agents drawing and switching markets at once would each work from what the other undid.
        if (tool?.writes && analyzing(chart)) return { ok: false, error: 'An analysis is running on this chart. Wait for it with check_analysis, or end it with stop_analysis.' };
        return callTool(tool, name, json, { chart, journal: this.journalOf(chart), signal: new AbortController().signal, limits: LIMITS });
    }

    private journalOf(chart: Vela): RunJournal {
        if (this.journal?.chart !== chart) this.journal = new RunJournal(chart, ANALYST, `control-${Date.now().toString(36)}-${(this.sessions += 1)}`);
        return this.journal;
    }

    private ownTools(): AgentTool[] {
        const wait = async (run: AnalysisRun): Promise<unknown> => {
            let timer: ReturnType<typeof setTimeout> | undefined;
            await Promise.race([run.done, new Promise((r) => (timer = setTimeout(r, this.host.waitMs ?? 45_000)))]);
            clearTimeout(timer);
            return report(run);
        };
        const current = (): AnalysisRun => {
            const run = this.host.analysis();
            if (!run) throw new ToolError('No analysis was started yet. Start one with start_analysis.');
            return run;
        };
        return [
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
                name: 'start_analysis',
                description:
                    'Hands the chart to the built-in AI analyst (its own model, its own cost), which studies the market, draws, and concludes. Returns its conclusion, or status "running" when it needs longer: then call check_analysis.',
                writes: true,
                parameters: { type: 'object', properties: { task: { type: 'string', description: 'What to analyze, in plain words. Default: the market on the chart.' } } },
                run: (args: { task?: string }) => wait(this.host.analyze(args.task)),
            },
            {
                name: 'check_analysis',
                description: 'Waits for the running analysis and returns where it stands, or how the last one ended.',
                parameters: { type: 'object', properties: {} },
                run: () => wait(current()),
            },
            {
                name: 'stop_analysis',
                description: 'Stops the running analysis. What it drew so far stays; discard_changes takes it back.',
                parameters: { type: 'object', properties: {} },
                run: () => {
                    const run = current();
                    run.stop();
                    return wait(run);
                },
            },
            {
                name: 'discard_changes',
                description: 'Takes back everything done to the chart, by your own calls since the last keep_changes ("mine") or by the last analysis ("analysis"). The user\'s work stays.',
                writes: true,
                parameters: { type: 'object', properties: { of: { type: 'string', enum: ['mine', 'analysis'] } }, required: ['of'] },
                run: async (args: { of: 'mine' | 'analysis' }, { journal }) => {
                    if (args.of === 'analysis') await current().discard();
                    else {
                        await journal.discard();
                        this.journal = null;
                    }
                    return { discarded: args.of };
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

function report(run: AnalysisRun): unknown {
    const steps = run.messages.flatMap((m) => (m.role === 'assistant' ? m.calls.map((c) => c.name) : []));
    const { input, output } = run.usage;
    return {
        status: run.status,
        ...(run.note ? { note: run.note } : {}),
        model: run.model,
        conclusion: run.conclusion,
        drawing_ids: run.drawings,
        steps_so_far: steps,
        tokens: { input, output },
    };
}
