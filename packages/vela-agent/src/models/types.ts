// The one shape every model provider is spoken to through. An adapter turns it into its
// provider's request and the streamed answer back; the run knows no provider.
import type { JsonSchema } from '../tools/schema';

export interface ToolCall {
    id: string;
    name: string;
    /** The arguments as the model wrote them. They may not be valid JSON. */
    arguments: string;
}

export type ModelMessage =
    | { role: 'user'; text: string }
    | {
          role: 'assistant';
          text: string;
          calls: ToolCall[];
          /** What the provider wants sent back untouched with this message (its reasoning blocks,
           *  their signatures). Only the adapter that made it reads it. */
          native?: { by: string; data: unknown };
      }
    | { role: 'tool'; callId: string; name: string; text: string; failed?: boolean };

export interface ToolSpec {
    name: string;
    description: string;
    parameters: JsonSchema;
}

export interface ModelRequest {
    system: string;
    messages: readonly ModelMessage[];
    tools: readonly ToolSpec[];
    signal: AbortSignal;
    /** Pieces of the answer as they stream in. */
    onText?(piece: string): void;
    /** Pieces of the model's visible reasoning, where the provider shows any. */
    onReasoning?(piece: string): void;
}

export interface Usage {
    /** Every input token, cached ones included. */
    input: number;
    /** The part of `input` served from the provider's cache, at a lower price. */
    cached: number;
    output: number;
}

export interface ModelReply {
    message: Extract<ModelMessage, { role: 'assistant' }>;
    /** `length`: the answer was cut off, so its tool calls may be incomplete. */
    stop: 'end' | 'tools' | 'length' | 'refused';
    usage: Usage;
}

export interface ModelAdapter {
    /** The model's id at its provider. */
    readonly model: string;
    complete(request: ModelRequest): Promise<ModelReply>;
}

export type ModelErrorKind = 'auth' | 'balance' | 'rate_limit' | 'request' | 'server' | 'network' | 'aborted';

/** A failed call to a provider. The message is fit to show: it never holds the key. */
export class ModelError extends Error {
    override readonly name = 'ModelError';
    constructor(
        readonly kind: ModelErrorKind,
        message: string,
        readonly status?: number,
    ) {
        super(message);
    }
}
