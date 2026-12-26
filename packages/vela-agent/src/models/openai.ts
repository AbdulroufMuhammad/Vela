// The chat-completions protocol most providers speak, DeepSeek among them.
import { cutOff, keyOf, parseEvent, streamError, streamJson, type HttpOptions } from './http';
import type { ModelAdapter, ModelMessage, ModelReply, ToolCall, Usage } from './types';

export interface OpenAICompatibleOptions extends HttpOptions {
    /** Up to and without `/chat/completions`. */
    baseUrl: string;
    model: string;
    /** The request field that carries `maxTokens`; OpenAI's newer models want `max_completion_tokens`. */
    maxTokensField?: 'max_tokens' | 'max_completion_tokens';
}

const BY = 'openai-compatible';

interface Chunk {
    error?: { message?: string };
    choices?: Array<{
        delta?: {
            content?: string | null;
            reasoning_content?: string | null;
            tool_calls?: Array<{ index?: number; id?: string; function?: { name?: string; arguments?: string } }>;
        };
        finish_reason?: string | null;
    }>;
    usage?: {
        prompt_tokens?: number;
        completion_tokens?: number;
        prompt_cache_hit_tokens?: number;
        prompt_tokens_details?: { cached_tokens?: number };
    } | null;
}

export function openAICompatible(options: OpenAICompatibleOptions): ModelAdapter {
    return {
        model: options.model,
        async complete({ system, messages, tools, signal, onText, onReasoning }): Promise<ModelReply> {
            const key = await keyOf(options);
            let text = '';
            let reasoning: string | null = null;
            let finish: string | null = null;
            const calls: ToolCall[] = [];
            const usage: Usage = { input: 0, cached: 0, output: 0 };
            await streamJson(
                `${options.baseUrl.replace(/\/+$/, '')}/chat/completions`,
                key ? { authorization: `Bearer ${key}` } : {},
                {
                    model: options.model,
                    messages: [{ role: 'system', content: system }, ...messages.map(toWire)],
                    ...(tools.length ? { tools: tools.map((t) => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.parameters } })) } : {}),
                    stream: true,
                    stream_options: { include_usage: true },
                    [options.maxTokensField ?? 'max_tokens']: options.maxTokens ?? 32_000,
                    ...options.body,
                },
                options,
                signal,
                (data) => {
                    if (data === '[DONE]') return;
                    const chunk = parseEvent(data) as Chunk;
                    if (chunk.error) throw streamError(chunk.error.message);
                    if (chunk.usage) {
                        usage.input = chunk.usage.prompt_tokens ?? usage.input;
                        usage.output = chunk.usage.completion_tokens ?? usage.output;
                        usage.cached = chunk.usage.prompt_cache_hit_tokens ?? chunk.usage.prompt_tokens_details?.cached_tokens ?? usage.cached;
                    }
                    const choice = chunk.choices?.[0];
                    if (!choice) return;
                    if (choice.finish_reason) finish = choice.finish_reason;
                    const { content, reasoning_content: thought, tool_calls: pieces } = choice.delta ?? {};
                    if (typeof thought === 'string') {
                        reasoning = (reasoning ?? '') + thought;
                        if (thought) onReasoning?.(thought);
                    }
                    if (content) {
                        text += content;
                        onText?.(content);
                    }
                    for (const piece of pieces ?? []) {
                        const at = piece.index ?? calls.length;
                        const call = (calls[at] ??= { id: '', name: '', arguments: '' });
                        if (piece.id) call.id = piece.id;
                        if (piece.function?.name) call.name += piece.function.name;
                        call.arguments += piece.function?.arguments ?? '';
                    }
                },
            );
            if (finish === null) throw cutOff();
            const whole = calls.filter(Boolean);
            whole.forEach((c, i) => (c.id ||= `call_${messages.length}_${i}`));
            return {
                message: { role: 'assistant', text, calls: whole, ...(reasoning !== null ? { native: { by: BY, data: reasoning } } : {}) },
                stop: finish === 'length' || finish === 'insufficient_system_resource' || finish === 'aborted' ? 'length' : finish === 'content_filter' ? 'refused' : whole.length ? 'tools' : 'end',
                usage,
            };
        },
    };
}

function toWire(m: ModelMessage): unknown {
    if (m.role === 'user') return { role: 'user', content: m.text };
    if (m.role === 'tool') return { role: 'tool', tool_call_id: m.callId, content: m.text };
    return {
        role: 'assistant',
        content: m.text || (m.calls.length ? null : ''),
        // A provider that reasons before its tool calls refuses the next request without it.
        ...(m.native?.by === BY ? { reasoning_content: m.native.data } : {}),
        ...(m.calls.length ? { tool_calls: m.calls.map((c) => ({ id: c.id, type: 'function', function: { name: c.name, arguments: c.arguments || '{}' } })) } : {}),
    };
}

/** DeepSeek's flash model. `effort` sets how long it thinks first; `none` answers at once. */
export function deepseek(options: Omit<HttpOptions, 'body'> & { baseUrl?: string; effort?: 'none' | 'low' | 'high' | 'max' } = {}): ModelAdapter {
    const { baseUrl = 'https://api.deepseek.com', effort = 'low', ...rest } = options;
    return openAICompatible({ ...rest, model: 'deepseek-flash', baseUrl, body: { reasoning_effort: effort } });
}
