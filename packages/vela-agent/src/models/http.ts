// What the HTTP adapters share: the request with its retries, and the event stream.
import { ModelError, type ModelErrorKind } from './types';

export interface HttpOptions {
    /** The key, or a function that returns it. Leave it out when a proxy adds it. */
    apiKey?: string | (() => string | undefined | Promise<string | undefined>);
    /** Extra request headers. */
    headers?: Readonly<Record<string, string>>;
    /** Extra fields for the request body, for what a provider alone understands. */
    body?: Readonly<Record<string, unknown>>;
    /** The most tokens one answer may take, reasoning included. */
    maxTokens?: number;
    /** Tries after a failure that may pass (busy, overloaded, connection lost). Default 3. */
    retries?: number;
    /** Give up when the stream says nothing for this long. Default two minutes. */
    idleMs?: number;
    fetch?: typeof fetch;
}

export function keyOf(options: HttpOptions): Promise<string | undefined> {
    return Promise.resolve(typeof options.apiKey === 'function' ? options.apiKey() : options.apiKey);
}

const KINDS: Readonly<Record<number, ModelErrorKind>> = { 401: 'auth', 402: 'balance', 403: 'auth', 408: 'server', 429: 'rate_limit' };
const SAID: Readonly<Record<ModelErrorKind, string>> = {
    auth: 'The model provider refused the API key.',
    balance: 'The model provider account has no balance left.',
    rate_limit: 'The model provider is limiting requests.',
    request: 'The model provider did not accept the request.',
    server: 'The model provider had an error.',
    network: 'The model provider could not be reached.',
    aborted: 'Stopped.',
};

function fail(kind: ModelErrorKind, detail = '', status?: number): ModelError {
    return new ModelError(kind, detail ? `${SAID[kind]} ${detail}` : SAID[kind], status);
}

/** POST and hand each event's data to `onData`, retrying only while no event has come in. */
export async function streamJson(
    url: string,
    headers: Record<string, string>,
    body: unknown,
    options: HttpOptions,
    signal: AbortSignal,
    onData: (data: string) => void,
): Promise<void> {
    const tries = (options.retries ?? 3) + 1;
    for (let attempt = 1; ; attempt += 1) {
        let started = false;
        let wait = 500 * 2 ** (attempt - 1);
        try {
            if (signal.aborted) throw fail('aborted');
            const response = await (options.fetch ?? fetch)(url, {
                method: 'POST',
                headers: { 'content-type': 'application/json', ...headers, ...options.headers },
                body: JSON.stringify(body),
                signal,
            });
            if (!response.ok) {
                const after = Number(response.headers.get('retry-after'));
                if (after > 0) wait = after * 1000;
                throw fail(KINDS[response.status] ?? (response.status >= 500 ? 'server' : 'request'), await reasonOf(response), response.status);
            }
            if (!response.body) throw fail('network', 'It sent an empty answer.');
            await readEvents(response.body, options.idleMs ?? 120_000, (data) => {
                started = true;
                onData(data);
            });
            return;
        } catch (err) {
            if (signal.aborted) throw fail('aborted');
            const error = err instanceof ModelError ? err : fail('network', err instanceof Error ? err.message : String(err));
            const passing = error.kind === 'rate_limit' || error.kind === 'server' || error.kind === 'network';
            // Half an answer was already passed on: asking again would repeat it.
            if (!passing || started || attempt >= tries || wait > 30_000) throw error;
            await pause(wait, signal);
        }
    }
}

/** The provider's own words, when it gave any: `{ error: { message } }` for all of them so far. */
async function reasonOf(response: Response): Promise<string> {
    const text = await response.text().catch(() => '');
    try {
        const parsed = JSON.parse(text) as { error?: { message?: unknown } | string; message?: unknown };
        const said = typeof parsed.error === 'string' ? parsed.error : (parsed.error?.message ?? parsed.message);
        return typeof said === 'string' ? said.slice(0, 300) : '';
    } catch {
        return '';
    }
}

function pause(ms: number, signal: AbortSignal): Promise<void> {
    return new Promise((resolve) => {
        const done = (): void => {
            clearTimeout(timer);
            signal.removeEventListener('abort', done);
            resolve();
        };
        const timer = setTimeout(done, ms);
        signal.addEventListener('abort', done);
    });
}

/** Server-sent events, whatever way the network cut them up. */
async function readEvents(body: ReadableStream<Uint8Array>, idleMs: number, onData: (data: string) => void): Promise<void> {
    const reader = body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let data: string[] = [];
    const line = (text: string): void => {
        if (text === '') {
            if (data.length) onData(data.join('\n'));
            data = [];
        } else if (text.startsWith('data:')) data.push(text.slice(5).replace(/^ /, ''));
    };
    try {
        for (;;) {
            let timer: ReturnType<typeof setTimeout> | undefined;
            const idle = new Promise<never>((_, reject) => {
                timer = setTimeout(() => reject(fail('network', 'Its answer stopped coming.')), idleMs);
            });
            const { done, value } = await Promise.race([reader.read(), idle]).finally(() => clearTimeout(timer));
            buffer += done ? decoder.decode() : decoder.decode(value, { stream: true });
            const lines = buffer.split(/\r?\n/);
            // A lone \r at the end may be half of a \r\n: it stays in the buffer with its line.
            buffer = lines.pop()!;
            lines.forEach(line);
            if (!done) continue;
            line(buffer.replace(/\r$/, ''));
            line('');
            return;
        }
    } finally {
        void reader.cancel().catch(() => undefined);
    }
}

export function parseEvent(data: string): Record<string, unknown> {
    try {
        return JSON.parse(data) as Record<string, unknown>;
    } catch {
        throw fail('server', 'It sent an answer that could not be read.');
    }
}

export function streamError(message: unknown): ModelError {
    return fail('server', typeof message === 'string' ? message.slice(0, 300) : '');
}

export function cutOff(): ModelError {
    return fail('network', 'Its answer ended halfway.');
}
