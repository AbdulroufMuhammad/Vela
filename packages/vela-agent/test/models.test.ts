// Milestone 2.3: the provider's protocol, spoken over real HTTP to a local server.
import { afterEach, describe, expect, it } from 'vitest';
import { ModelError, openAICompatible, type OpenAICompatibleOptions, type ModelAdapter, type ModelMessage, type ModelRequest } from '../src';
// @ts-expect-error -- a test helper, plain JavaScript
import { closeProvider, provider, stream } from './provider.mjs';

/** The server's side of a request, as far as these tests write it. */
interface Res {
    writeHead(status: number, headers?: object): Res;
    write(text: string, sent?: () => void): boolean;
    end(text?: string): void;
    destroy(): void;
}

afterEach(closeProvider);

const make = (o: Omit<OpenAICompatibleOptions, 'model'>): ModelAdapter => openAICompatible({ model: 'some-model', body: { reasoning_effort: 'low' }, ...o });

const events = (list: unknown[], eol = '\n'): string => list.map((e) => `data: ${typeof e === 'string' ? e : JSON.stringify(e)}${eol}${eol}`).join('');
const failWith = (status: number, body: unknown = { error: { message: `said ${status}` } }, headers = {}) => (res: Res) => res.writeHead(status, headers).end(JSON.stringify(body));

const TOOLS = [{ name: 'draw', description: 'Draws', parameters: { type: 'object', properties: { price: { type: 'number' } } } }] as const;
const ask = (model: ModelAdapter, messages: ModelMessage[] = [{ role: 'user', text: 'Go' }], over: Partial<ModelRequest> = {}) =>
    model.complete({ system: 'Sys', messages, tools: TOOLS, signal: new AbortController().signal, ...over });
const errorOf = async (p: Promise<unknown>): Promise<ModelError> => {
    const err = await p.then(() => null, (e: unknown) => e);
    expect(err).toBeInstanceOf(ModelError);
    return err as ModelError;
};

const delta = (d: unknown, finish: string | null = null) => ({ choices: [{ index: 0, delta: d, finish_reason: finish }] });
const CHAT = [
    delta({ role: 'assistant', content: null, reasoning_content: 'Think' }),
    delta({ reasoning_content: 'ing é' }),
    delta({ content: 'Ну ' }),
    delta({ content: '📈' }),
    delta({ tool_calls: [{ index: 0, id: 'a', type: 'function', function: { name: 'draw', arguments: '' } }] }),
    delta({ tool_calls: [{ index: 0, function: { arguments: '{"pri' } }] }),
    delta({ tool_calls: [{ index: 1, id: 'b', type: 'function', function: { name: 'draw', arguments: '{}' } }] }),
    delta({ tool_calls: [{ index: 0, function: { arguments: 'ce":5}' } }] }),
    delta({}, 'tool_calls'),
    { choices: [], usage: { prompt_tokens: 100, completion_tokens: 20, prompt_cache_hit_tokens: 64 } },
    '[DONE]',
];

describe('chat completions', () => {
    it.each([1, 7, 1e9])('reads an answer sent in pieces of %d bytes', async (size) => {
        const { url, seen } = await provider(stream(`: keep-alive\r\n\r\n${events(CHAT, '\r\n')}`, size));
        const text: string[] = [];
        const reasoning: string[] = [];
        const reply = await ask(make({ baseUrl: url, apiKey: 'k-1' }), undefined, { onText: (t) => text.push(t), onReasoning: (t) => reasoning.push(t) });
        expect(reply).toMatchObject({
            stop: 'tools',
            usage: { input: 100, cached: 64, output: 20 },
            message: { text: 'Ну 📈', calls: [{ id: 'a', name: 'draw', arguments: '{"price":5}' }, { id: 'b', name: 'draw', arguments: '{}' }] },
        });
        expect(text).toEqual(['Ну ', '📈']);
        expect(reasoning.join('')).toBe('Thinking é');
        expect(seen[0]).toMatchObject({ url: '/chat/completions', headers: { authorization: 'Bearer k-1' } });
        expect(seen[0]!.body).toMatchObject({
            model: 'some-model',
            stream: true,
            stream_options: { include_usage: true },
            reasoning_effort: 'low',
            messages: [{ role: 'system', content: 'Sys' }, { role: 'user', content: 'Go' }],
            tools: [{ type: 'function', function: { name: 'draw', description: 'Draws', parameters: TOOLS[0].parameters } }],
        });
        expect(seen[0]!.body).not.toHaveProperty('tool_choice'); // refused while the model thinks
    });

    it('sends its reasoning back with the tool results, as some providers demand', async () => {
        const { url, seen } = await provider(stream(events(CHAT)), stream(events([delta({ content: 'Done' }, 'stop')])));
        const model = make({ baseUrl: url });
        const first = await ask(model);
        const second = await ask(model, [{ role: 'user', text: 'Go' }, first.message, { role: 'tool', callId: 'a', name: 'draw', text: '{"ok":1}' }, { role: 'tool', callId: 'b', name: 'draw', text: '{}' }]);
        expect(second).toMatchObject({ stop: 'end', message: { text: 'Done', calls: [] } });
        expect(seen[1]!.headers.authorization).toBeUndefined(); // a proxy may add the key
        expect(seen[1]!.body.messages.slice(2)).toEqual([
            {
                role: 'assistant',
                content: 'Ну 📈',
                reasoning_content: 'Thinking é',
                tool_calls: [
                    { id: 'a', type: 'function', function: { name: 'draw', arguments: '{"price":5}' } },
                    { id: 'b', type: 'function', function: { name: 'draw', arguments: '{}' } },
                ],
            },
            { role: 'tool', tool_call_id: 'a', content: '{"ok":1}' },
            { role: 'tool', tool_call_id: 'b', content: '{}' },
        ]);
    });

    it('says when the answer was cut off by its length', async () => {
        const { url } = await provider(stream(events([delta({ content: 'Half' }, 'length')])));
        expect((await ask(make({ baseUrl: url }))).stop).toBe('length');
    });
});

const good = events([delta({ content: 'ok' }, 'stop')]);
const half = events([delta({ content: 'par' })]);

describe('when it fails', () => {
    it.each([
        [400, 'request'],
        [401, 'auth'],
        [402, 'balance'],
        [422, 'request'],
    ] as const)('%d is not asked again', async (status, kind) => {
        const { url, seen } = await provider(failWith(status));
        const err = await errorOf(ask(make({ baseUrl: url, apiKey: 'sk-secret' })));
        expect(err).toMatchObject({ kind, status });
        expect(err.message).toContain(`said ${status}`);
        expect(err.message).not.toContain('sk-secret');
        expect(seen).toHaveLength(1);
    });

    it('busy and overloaded are asked again, after the time it names', async () => {
        const { url, seen } = await provider(failWith(429, {}, { 'retry-after': '0.05' }), failWith(503, 'not json', { 'retry-after': '0.05' }), stream(good));
        expect((await ask(make({ baseUrl: url }))).message.text).toBe('ok');
        expect(seen).toHaveLength(3);
    });

    it('gives up after its retries', async () => {
        const { url, seen } = await provider(failWith(500, {}, { 'retry-after': '0.01' }));
        expect((await errorOf(ask(make({ baseUrl: url, retries: 2 })))).kind).toBe('server');
        expect(seen).toHaveLength(3);
    });

    it('an answer that breaks off is an error, and is not asked twice', async () => {
        const { url, seen } = await provider(stream(half));
        expect(await errorOf(ask(make({ baseUrl: url })))).toMatchObject({ kind: 'network', message: expect.stringContaining('halfway') });
        expect(seen).toHaveLength(1);
    });

    it('a connection lost halfway is an error, and is not asked twice', async () => {
        const { url, seen } = await provider((res: Res) => res.writeHead(200).write(half, () => setTimeout(() => res.destroy(), 20)));
        const text: string[] = [];
        expect((await errorOf(ask(make({ baseUrl: url }), undefined, { onText: (t) => text.push(t) }))).kind).toBe('network');
        expect(text).toEqual(['par']); // asked again, the reader would have seen it twice
        expect(seen).toHaveLength(1);
    });

    it('an error inside the stream is an error', async () => {
        const { url } = await provider(stream(half + events([{ type: 'error', error: { message: 'Overloaded' } }])));
        expect(await errorOf(ask(make({ baseUrl: url })))).toMatchObject({ kind: 'server', message: expect.stringContaining('Overloaded') });
    });

    it('a stream that goes silent is given up', async () => {
        const { url } = await provider((res: Res) => res.writeHead(200).write(half));
        expect(await errorOf(ask(make({ baseUrl: url, idleMs: 60 })))).toMatchObject({ message: expect.stringContaining('stopped coming') });
    });

    it('stopping ends the request at once', async () => {
        const { url } = await provider((res: Res) => res.writeHead(200).write(half));
        const abort = new AbortController();
        const p = ask(make({ baseUrl: url }), undefined, { signal: abort.signal, onText: () => abort.abort() });
        expect((await errorOf(p)).kind).toBe('aborted');
    });

    it('no connection is a network error', async () => {
        expect((await errorOf(ask(make({ baseUrl: 'http://127.0.0.1:9', retries: 0 })))).kind).toBe('network');
    });
});
