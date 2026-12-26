import type { Vela } from '@luxalgo/vela';
import type { RunJournal } from '../journal';
import type { JsonSchema } from './schema';

/** What a tool gets to work with. Everything comes through here: a tool holds no state. */
export interface ToolContext {
    readonly chart: Vela;
    readonly journal: RunJournal;
    readonly signal: AbortSignal;
    readonly limits: { drawings: number; indicators: number };
}

export interface AgentTool {
    readonly name: string;
    readonly description: string;
    readonly parameters: JsonSchema;
    /** Whether it changes the chart (a read-only run offers none of these). */
    readonly writes?: boolean;
    /** Returns what the model reads, as plain JSON. Throws {@link ToolError} for what the model can fix. */
    run(args: any, ctx: ToolContext): unknown;
}

/** A refusal written for the model: it says what is wrong and, where it helps, what to do. */
export class ToolError extends Error {
    override readonly name = 'ToolError';
}
