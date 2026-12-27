// The analyst behind the playground's chat: each message starts the Claude Code installed on this
// computer, under its own login, and its answer streams back to the page that asked. It gets the
// chart's tools and Twelve Data's, and none of Claude Code's own: no shell, no files, no web.
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { isLoopback } from './vela-mcp.mjs';

const MODEL = /^[a-z0-9][a-z0-9.-]*$/;
const SESSION = /^[0-9a-f-]{36}$/;
/** What an outside agent needs to manage its own changes. In the chat, the page's Undo does it. */
const PAGE_ONLY = ['keep_changes', 'discard_changes'];
const MAX_TURNS = 60;

/** The command line of one message. File names are relative to the folder it runs in. */
export function argsFor({ model, session, config }) {
    return [
        '-p',
        ...['--output-format', 'stream-json', '--verbose', '--include-partial-messages'],
        ...['--system-prompt-file', 'prompt.txt'],
        ...['--mcp-config', config, '--strict-mcp-config'],
        ...['--tools', '', '--allowedTools', 'mcp__vela,mcp__twelvedata'],
        ...['--disallowedTools', PAGE_ONLY.map((t) => `mcp__vela__${t}`).join(',')],
        // The person's own hooks, plugins and permissions are for their coding, not for this.
        ...['--setting-sources', '', '--disable-slash-commands'],
        ...['--max-turns', String(MAX_TURNS)],
        ...(MODEL.test(model ?? '') ? ['--model', model] : []),
        ...(SESSION.test(session ?? '') ? ['--resume', session] : []),
    ];
}

/** Turns Claude Code's output, cut anywhere, into the chat's events. */
export function reader(emit) {
    let rest = '';
    const line = (text) => {
        let m;
        try {
            m = JSON.parse(text);
        } catch {
            return; // not one of its messages
        }
        if (m.type === 'system' && m.subtype === 'init') {
            const twelve = m.mcp_servers?.find((s) => s.name === 'twelvedata')?.status;
            emit({ type: 'start', session: m.session_id, model: m.model, ...(twelve ? { twelvedata: twelve } : {}) });
        } else if (m.type === 'stream_event') {
            const { delta } = m.event ?? {};
            if (delta?.type === 'text_delta') emit({ type: 'text', text: delta.text });
            else if (delta?.type === 'thinking_delta' && delta.thinking) emit({ type: 'thinking', text: delta.thinking });
        } else if (m.type === 'assistant') {
            for (const c of m.message?.content ?? []) if (c.type === 'tool_use') emit({ type: 'call', id: c.id, name: c.name, args: c.input ?? {} });
        } else if (m.type === 'user' && Array.isArray(m.message?.content)) {
            for (const c of m.message.content) {
                if (c.type !== 'tool_result') continue;
                const parts = Array.isArray(c.content) ? c.content : [{ type: 'text', text: String(c.content ?? '') }];
                const picture = parts.find((p) => p.type === 'image')?.source;
                emit({
                    type: 'result',
                    id: c.tool_use_id,
                    ok: !c.is_error,
                    text: parts.map((p) => p.text ?? '').join(''),
                    ...(picture?.data ? { image: `data:${picture.media_type};base64,${picture.data}` } : {}),
                });
            }
        } else if (m.type === 'result') {
            emit({ type: 'end', ok: !m.is_error && m.subtype === 'success', ...(m.is_error || m.subtype !== 'success' ? { note: noteOf(m) } : {}) });
        }
    };
    return (chunk) => {
        const lines = (rest + chunk).split('\n');
        rest = lines.pop();
        for (const l of lines) if (l) line(l);
    };
}

function noteOf(m) {
    if (m.subtype === 'error_max_turns') return `It stopped after ${MAX_TURNS} steps. Ask it to go on.`;
    const text = m.result || m.errors?.join(' ') || 'Claude Code ended with an error.';
    return /log ?in|authenticat|api key/i.test(text) ? `Claude Code is not signed in. Run \`claude\` in a terminal once and sign in. (${text})` : text;
}

/** One message, run to its end. Emits exactly one `end`, last. */
export function ask({ text, model, session, prompt, servers }, emit, { command = process.env.VELA_CLAUDE || 'claude', dir = join(tmpdir(), 'vela-analyst') } = {}) {
    let ended = false;
    let stopped = false;
    const send = (e) => {
        if (ended) return;
        if (e.type === 'end') ended = true;
        emit(stopped && e.type === 'end' ? { type: 'end', ok: false, stopped: true } : e);
    };
    // Outside the repository, whose notes to coding agents are not for the analyst. One folder for
    // all messages: Claude Code finds a session again by the folder it ran in.
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    writeFileSync(join(dir, 'prompt.txt'), prompt);
    // One per message: it holds the pass to the page that asked, and two pages may ask at once.
    const config = `mcp-${randomUUID()}.json`;
    writeFileSync(join(dir, config), JSON.stringify({ mcpServers: servers }), { mode: 0o600 });
    // Windows starts an installed command through its shell, which drops empty arguments.
    const shell = process.platform === 'win32';
    const args = argsFor({ model, session, config });
    const child = spawn(command, shell ? args.map((a) => a || '""') : args, { cwd: dir, shell, stdio: ['pipe', 'pipe', 'pipe'] });
    let errors = '';
    child.stdin.on('error', () => {}); // it may be gone before it read the message
    child.stdin.end(text);
    const read = reader(send);
    child.stdout.setEncoding('utf8').on('data', read);
    child.stderr.setEncoding('utf8').on('data', (t) => (errors = (errors + t).slice(-600)));
    child.on('error', (err) => send({ type: 'end', ok: false, note: err.code === 'ENOENT' ? 'Claude Code is not installed on this computer. Install it, run `claude` once to sign in, and try again.' : err.message }));
    child.on('close', (code) => {
        unlinkSync(join(dir, config));
        read('\n');
        send({ type: 'end', ok: false, note: errors.trim() || `Claude Code ended unexpectedly (${code}).` });
    });
    return {
        stop() {
            stopped = true;
            child.kill();
        },
    };
}

/** Twelve Data as `.mcp.json` declares it: the same entry a sign-in in Claude Code is kept for. */
export function twelveData(root) {
    try {
        const entry = JSON.parse(readFileSync(join(root, '.mcp.json'), 'utf8')).mcpServers?.twelvedata;
        return entry ? { twelvedata: entry } : {};
    } catch {
        return {};
    }
}

/** Needs velaMcp() beside it: that is how Claude reaches the chart of the page that asked. */
export function claudeAnalyst() {
    return {
        name: 'claude-analyst',
        apply: 'serve',
        configureServer(server) {
            const running = new Map();
            const mcp = server.config.plugins.find((p) => p.name === 'vela-mcp').api;
            const ledger = server.config.plugins.find((p) => p.name === 'replay-test')?.api;
            server.ws.on('claude:ask', async ({ id, text, model, session, test }, client) => {
                const emit = (event) => {
                    if (test) ledger.hear(test, event);
                    client.send('claude:event', { id, event });
                };
                // Whoever reaches this spends the owner's Claude plan, so a shared dev server must not offer it.
                if (!isLoopback(client.socket?._socket?.remoteAddress)) return emit({ type: 'end', ok: false, note: 'The analyst answers only on the computer it runs on.' });
                if (running.has(client)) return emit({ type: 'end', ok: false, note: 'It is still answering the last message.' });
                const refused = test && ledger.admit(test);
                if (refused) return client.send('claude:event', { id, event: { type: 'end', ok: false, note: refused } });
                let early = false;
                running.set(client, { stop: () => void (early = true) }); // taken while the prompt loads
                const pass = mcp.admit(client);
                try {
                    const { ANALYST_PROMPT } = await server.ssrLoadModule('/@fs' + new URL('../packages/vela-agent/src/index.ts', import.meta.url).pathname);
                    const { port } = server.httpServer.address();
                    const servers = {
                        vela: { type: 'http', url: `http://localhost:${port}/mcp?page=${pass}` }, // Twelve Data knows today's prices, and a case of the replay test must not.
                        ...(test ? {} : twelveData(server.config.root + '/..')),
                    };
                    if (early) throw Object.assign(new Error(), { stopped: true });
                    const run = ask({ text: String(text), model, session, prompt: ANALYST_PROMPT, servers }, (event) => {
                        if (event.type === 'end') {
                            running.delete(client);
                            mcp.dismiss(pass);
                        }
                        emit(event);
                    });
                    running.set(client, run);
                } catch (err) {
                    running.delete(client);
                    mcp.dismiss(pass);
                    emit({ type: 'end', ok: false, ...(err.stopped ? { stopped: true } : { note: err.message }) });
                }
            });
            server.ws.on('claude:stop', (_data, client) => running.get(client)?.stop());
            server.ws.on('connection', (socket) => {
                socket.on('close', () => {
                    for (const [client, run] of running) {
                        if (client.socket !== socket) continue;
                        running.delete(client);
                        run.stop();
                    }
                });
            });
            server.httpServer?.on('close', () => running.forEach((run) => run.stop()));
        },
    };
}
