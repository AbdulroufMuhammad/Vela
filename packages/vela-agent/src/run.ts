// One analysis, from the question to the conclusion: ask the model, run the tools it calls, give
// it the results, until it finishes, is stopped, or reaches a limit.
import type { Vela } from '@luxalgo/vela';
import { ANALYST, RunJournal } from './journal';
import { ModelError, type ModelAdapter, type ModelMessage, type ToolSpec, type Usage } from './models/types';
import { DEFAULT_TASK, SYSTEM } from './prompt';
import { analystTools, callTool, type AgentTool, type Conclusion, type ToolContext } from './tools';

export interface RunLimits {
    /** Answers the model may give. */
    turns: number;
    /** Tool calls over the whole run. */
    calls: number;
    /** Input and output tokens over the whole run. */
    tokens: number;
    seconds: number;
    drawings: number;
    indicators: number;
}

export const DEFAULT_LIMITS: Readonly<RunLimits> = { turns: 24, calls: 80, tokens: 600_000, seconds: 300, drawings: 40, indicators: 6 };

export type RunEvent =
    | { type: 'text' | 'reasoning'; text: string }
    | { type: 'call'; id: string; name: string; args: string }
    | { type: 'result'; id: string; name: string; ok: boolean; text: string }
    | { type: 'usage'; usage: Usage }
    | { type: 'end'; status: RunStatus; note: string };

/**
 * `completed`: the analyst finished with a conclusion. `stopped`: `stop()`, or the user moved the
 * chart to another market. `limit`: a limit of the run was reached. `failed`: the model could not
 * be reached, refused, or kept making the same mistake.
 */
export type RunStatus = 'running' | 'completed' | 'stopped' | 'limit' | 'failed';

export interface AnalyzeOptions {
    chart: Vela;
    model: ModelAdapter;
    /** What to analyze, in the user's words. */
    task?: string;
    /** The messages of an earlier run, to go on from it. */
    history?: readonly ModelMessage[];
    /** Extra instructions after the analyst's own (a house style, a strategy to follow). */
    instructions?: string;
    limits?: Partial<RunLimits>;
    /** Extra tools of the host's own. */
    tools?: readonly AgentTool[];
    onEvent?(event: RunEvent): void;
}

export interface AnalysisRun {
    readonly id: string;
    readonly model: string;
    readonly status: RunStatus;
    /** Why it ended, in a sentence. */
    readonly note: string;
    readonly conclusion: Conclusion | null;
    readonly usage: Readonly<Usage>;
    /** The conversation so far, to pass as `history` of a next run. */
    readonly messages: readonly ModelMessage[];
    /** The ids of the drawings it placed that are still its own. */
    readonly drawings: readonly string[];
    /** Resolves when the run has ended, whatever way. Never rejects. */
    readonly done: Promise<AnalysisRun>;
    stop(): void;
    /** Accept what it drew: a later `discard()` does nothing. */
    keep(): void;
    /** End the run and take back everything it did to the chart. */
    discard(): Promise<void>;
}

/** The chart a run is working on: two at once would switch markets under each other. */
const busy = new WeakSet<Vela>();
let runs = 0;

/** Whether an analysis is running on the chart. */
export function analyzing(chart: Vela): boolean {
    return busy.has(chart);
}

/** Start an analysis. Throws when one is already running on the chart. */
export function analyze(options: AnalyzeOptions): AnalysisRun {
    if (busy.has(options.chart)) throw new Error('An analysis is already running on this chart.');
    busy.add(options.chart);
    return new Run(options);
}

const REPEATS = 3;

class Run implements AnalysisRun {
    readonly id = `${Date.now().toString(36)}-${(runs += 1)}`;
    readonly model: string;
    status: RunStatus = 'running';
    note = '';
    conclusion: Conclusion | null = null;
    readonly usage: Usage = { input: 0, cached: 0, output: 0 };
    readonly messages: ModelMessage[];
    readonly done: Promise<AnalysisRun>;

    private readonly abort = new AbortController();
    private readonly limits: RunLimits;
    private readonly journal: RunJournal;
    private readonly tools: Map<string, AgentTool>;
    private readonly deadline: number;
    private kept = false;
    private calls = 0;
    /** The market the run believes the chart shows. */
    private market: string;
    private readonly failures = new Map<string, number>();

    constructor(private readonly options: AnalyzeOptions) {
        const { chart, model } = options;
        this.model = model.model;
        this.limits = { ...DEFAULT_LIMITS, ...options.limits };
        this.journal = new RunJournal(chart, ANALYST, this.id);
        this.tools = new Map([...analystTools(), ...(options.tools ?? [])].map((t) => [t.name, t]));
        this.messages = [...(options.history ?? []), { role: 'user', text: options.task?.trim() || DEFAULT_TASK }];
        this.deadline = Date.now() + this.limits.seconds * 1000;
        this.market = marketOf(chart);
        // After this constructor: a host reads the run it was handed before the first event.
        this.done = Promise.resolve().then(() => this.work());
    }

    get drawings(): readonly string[] {
        return [...this.journal.drawings];
    }

    stop(): void {
        this.end('stopped', 'Stopped.');
        this.abort.abort();
    }

    keep(): void {
        this.kept = true;
    }

    async discard(): Promise<void> {
        this.stop();
        await this.done;
        if (this.kept) return;
        this.kept = true;
        await this.journal.discard();
    }

    private async work(): Promise<AnalysisRun> {
        const timer = setTimeout(() => {
            this.end('limit', `It reached its time limit of ${this.limits.seconds} seconds.`);
            this.abort.abort();
        }, this.limits.seconds * 1000);
        try {
            await this.loop();
        } catch (err) {
            this.end('failed', err instanceof Error ? err.message : String(err));
        } finally {
            clearTimeout(timer);
            busy.delete(this.options.chart);
        }
        this.emit({ type: 'end', status: this.status, note: this.note });
        return this;
    }

    /** The first reason to end is the one that counts. */
    private end(status: RunStatus, note: string): void {
        if (this.status !== 'running') return;
        this.status = status;
        this.note = note;
    }

    private emit(event: RunEvent): void {
        try {
            this.options.onEvent?.(event);
        } catch (err) {
            console.error('[vela-agent] an onEvent handler threw:', err);
        }
    }

    private async loop(): Promise<void> {
        const { chart, model, instructions } = this.options;
        const specs: ToolSpec[] = [...this.tools.values()].map(({ name, description, parameters }) => ({ name, description, parameters }));
        const system = instructions ? `${SYSTEM}\n\n${instructions}` : SYSTEM;
        const ctx: ToolContext = { chart, journal: this.journal, signal: this.abort.signal, limits: this.limits };
        let nudged = false;

        for (let turn = 1; this.status === 'running'; turn += 1) {
            if (turn > this.limits.turns) return this.end('limit', `It reached its limit of ${this.limits.turns} turns.`);
            let reply;
            try {
                reply = await model.complete({
                    system,
                    messages: this.messages,
                    tools: specs,
                    signal: this.abort.signal,
                    onText: (text) => this.status === 'running' && this.emit({ type: 'text', text }),
                    onReasoning: (text) => this.status === 'running' && this.emit({ type: 'reasoning', text }),
                });
            } catch (err) {
                if (err instanceof ModelError && err.kind === 'aborted') return this.end('stopped', 'Stopped.');
                throw err;
            }
            this.usage.input += reply.usage.input;
            this.usage.cached += reply.usage.cached;
            this.usage.output += reply.usage.output;
            this.emit({ type: 'usage', usage: { ...this.usage } });
            if (this.status !== 'running') return;

            const { message, stop } = reply;
            this.messages.push(message);
            if (stop === 'refused') {
                this.answerAll(message.calls, 'Not run.');
                return this.end('failed', 'The model declined to answer.');
            }
            if (message.calls.length === 0) {
                // It answered in words. The conclusion must be one that can be checked later, so it is asked for once.
                if (nudged) return this.end('failed', 'The model ended without a conclusion.');
                nudged = true;
                this.messages.push({ role: 'user', text: stop === 'length' ? 'Your answer was cut off. Go on, in smaller steps, and end with finish.' : 'Call finish with your conclusion.' });
                continue;
            }
            if (stop === 'length') {
                this.answerAll(message.calls, 'Not run: your answer was cut off. Send fewer calls at a time.');
                continue;
            }
            await this.runCalls(message.calls, ctx);
            if (this.status !== 'running') return;

            const left = this.limits.turns - turn;
            const spent = this.usage.input + this.usage.output;
            if (spent >= this.limits.tokens) return this.end('limit', `It reached its limit of ${this.limits.tokens} tokens.`);
            // Told once, while there is still room to conclude, rather than cut off without a word.
            const average = spent / turn;
            const low = left === 2 || (left > 2 && spent + average * 3 >= this.limits.tokens) || this.deadline - Date.now() < 30_000;
            if (low && !this.warned) {
                this.warned = true;
                this.messages.push({ role: 'user', text: 'You are close to the limit of this run. Draw only what is still essential and call finish now.' });
            }
        }
    }

    private warned = false;

    private async runCalls(calls: Extract<ModelMessage, { role: 'assistant' }>['calls'], ctx: ToolContext): Promise<void> {
        for (const [i, call] of calls.entries()) {
            const rest = calls.slice(i);
            if (this.status === 'running' && marketOf(this.options.chart) !== this.market) {
                this.end('stopped', 'The chart was moved to another market.');
            }
            // Every call gets an answer, even one that never ran: a conversation with an open call cannot be continued.
            if (this.status !== 'running') return this.answerAll(rest, 'Not run: the analysis was stopped.');
            if ((this.calls += 1) > this.limits.calls) {
                this.end('limit', `It reached its limit of ${this.limits.calls} tool calls.`);
                return this.answerAll(rest, 'Not run: the limit of this run was reached.');
            }
            this.emit({ type: 'call', id: call.id, name: call.name, args: call.arguments });
            const out = await callTool(this.tools.get(call.name), call.name, call.arguments, ctx);
            this.market = call.name === 'switch_market' ? marketOf(this.options.chart) : this.market;
            const text = JSON.stringify(out.ok ? out.value : { error: out.error }) ?? 'null';
            this.answer(call, text, !out.ok);
            this.emit({ type: 'result', id: call.id, name: call.name, ok: out.ok, text });

            if (out.ok && call.name === 'finish') {
                this.conclusion = out.value as Conclusion;
                this.end('completed', 'Done.');
            } else if (!out.ok) {
                const same = `${call.name} ${call.arguments}`;
                const times = (this.failures.get(same) ?? 0) + 1;
                this.failures.set(same, times);
                if (times >= REPEATS) this.end('failed', `The model repeated a refused ${call.name} call ${times} times.`);
            }
        }
    }

    private answer(call: { id: string; name: string }, text: string, failed: boolean): void {
        this.messages.push({ role: 'tool', callId: call.id, name: call.name, text, ...(failed ? { failed } : {}) });
    }

    private answerAll(calls: ReadonlyArray<{ id: string; name: string }>, error: string): void {
        for (const call of calls) this.answer(call, JSON.stringify({ error }), true);
    }
}

function marketOf(chart: Vela): string {
    return `${chart.market.symbol} ${chart.market.timeframe}`;
}
