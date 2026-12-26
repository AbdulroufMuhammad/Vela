// A model that follows a script: it lets the whole analyst run, on a real chart, with no provider
// and no cost. The tests and the playground's demo use it.
import { ModelError, type ModelAdapter, type ModelMessage, type ModelReply } from './types';

export interface ScriptedTurn {
    text?: string;
    reasoning?: string;
    /** Tool calls: the arguments as an object, or as the raw text a model might have sent. */
    calls?: Array<{ name: string; args?: unknown }>;
    stop?: ModelReply['stop'];
}

/** `next` sees the conversation so far, and with it every tool result, and returns the next turn. */
export function scriptedModel(next: (messages: readonly ModelMessage[], turn: number) => ScriptedTurn | Promise<ScriptedTurn>, model = 'scripted'): ModelAdapter {
    let turn = 0;
    return {
        model,
        async complete({ messages, signal, onText, onReasoning }) {
            if (signal.aborted) throw new ModelError('aborted', 'Stopped.');
            const t = await next(messages, turn);
            turn += 1;
            if (t.reasoning) onReasoning?.(t.reasoning);
            if (t.text) onText?.(t.text);
            const calls = (t.calls ?? []).map((c, i) => ({ id: `s${turn}_${i}`, name: c.name, arguments: typeof c.args === 'string' ? c.args : JSON.stringify(c.args ?? {}) }));
            return { message: { role: 'assistant', text: t.text ?? '', calls }, stop: t.stop ?? (calls.length ? 'tools' : 'end'), usage: { input: 100, cached: 0, output: 10 } };
        },
    };
}
