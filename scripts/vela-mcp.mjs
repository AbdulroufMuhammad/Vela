// The MCP address of the playground: Claude Code connects to http://localhost:5190/mcp and works on
// the chart of the open agent.html page. The page runs the calls; this end only speaks the protocol
// and passes them on.
import { randomUUID } from 'node:crypto';

const PAGE = '/agent.html';
const VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26'];
const CALL_MS = 100_000;

/** One JSON-RPC message in, its answer out; null for a notification, which gets none. */
export async function answer(message, { guide, specs, call }) {
    const { id, method, params } = message ?? {};
    if (id === undefined || id === null) return null;
    const result = (value) => ({ jsonrpc: '2.0', id, result: value });
    if (method === 'initialize') {
        const asked = params?.protocolVersion;
        return result({ protocolVersion: VERSIONS.includes(asked) ? asked : VERSIONS[0], capabilities: { tools: {} }, serverInfo: { name: 'vela', version: '0.1.0' }, instructions: guide });
    }
    if (method === 'ping') return result({});
    if (method === 'tools/list') return result({ tools: specs.map(({ name, description, parameters }) => ({ name, description, inputSchema: parameters })) });
    if (method === 'tools/call') {
        const out = await call(String(params?.name), JSON.stringify(params?.arguments ?? {}));
        if (!out.ok) return result({ content: [{ type: 'text', text: out.error }], isError: true });
        const picture = /^data:(image\/\w+);base64,(.+)$/s.exec(out.value?.image ?? '');
        return result({ content: [picture ? { type: 'image', mimeType: picture[1], data: picture[2] } : { type: 'text', text: JSON.stringify(out.value) }] });
    }
    return { jsonrpc: '2.0', id, error: { code: -32601, message: `Unknown method ${method}` } };
}

/**
 * Whether the request comes from a program on this computer. A web page always sends its origin
 * with a POST, and one that points its own name at this machine sends that name as the host.
 */
export function isLocal(req) {
    const host = String(req.headers.host ?? '').replace(/:\d+$/, '');
    return req.headers.origin === undefined && ['localhost', '127.0.0.1', '[::1]'].includes(host) && isLoopback(req.socket?.remoteAddress);
}

export function isLoopback(address) {
    const from = String(address ?? '').replace(/^::ffff:/, '');
    return from === '::1' || from.startsWith('127.');
}

async function bodyOf(req) {
    let text = '';
    for await (const chunk of req.setEncoding('utf8')) if ((text += chunk).length > 4e6) throw new Error('too long');
    return JSON.parse(text);
}

export function velaMcp() {
    /** The pages whose own analyst is at work, by the pass in its address. */
    const passes = new Map();
    return {
        name: 'vela-mcp',
        apply: 'serve',
        api: {
            /** An address suffix (`?page=…`) that reaches this page, whichever one was opened last. */
            admit(client) {
                const pass = randomUUID();
                passes.set(pass, client);
                return pass;
            },
            dismiss: (pass) => void passes.delete(pass),
        },
        configureServer(server) {
            let page = null;
            let ids = 0;
            const waiting = new Map();
            server.ws.on('vela:hello', (_data, client) => {
                if (page === client) return;
                page = client; // the page opened last
                client.socket.on('close', () => {
                    if (page === client) page = null;
                    for (const [id, w] of waiting) if (w.client === client) w.done({ ok: false, error: 'The chart page was closed or reloaded.' }, id);
                });
            });
            server.ws.on('vela:result', ({ id, out }) => waiting.get(id)?.done(out, id));

            const call = (pass, name, args) =>
                new Promise((resolve) => {
                    const to = pass ? passes.get(pass) : page;
                    if (!to) return resolve({ ok: false, error: `No chart is open. Ask the user to open http://localhost:${server.config.server.port}${PAGE} in a browser, or open it in one you control.` });
                    const timer = setTimeout(() => waiting.get(id)?.done({ ok: false, error: `${name} got no answer from the page.` }, id), CALL_MS);
                    const id = (ids += 1);
                    waiting.set(id, {
                        client: to,
                        done(out, key) {
                            clearTimeout(timer);
                            waiting.delete(key);
                            resolve(out);
                        },
                    });
                    to.send('vela:call', { id, name, args, own: Boolean(pass) });
                });

            server.middlewares.use('/mcp', async (req, res) => {
                const send = (status, value) => {
                    res.writeHead(status, { 'content-type': 'application/json' });
                    res.end(value === undefined ? undefined : JSON.stringify(value));
                };
                if (!isLocal(req)) return send(403, { error: 'Only programs on this computer may connect.' });
                if (req.method !== 'POST') return send(405);
                try {
                    const message = await bodyOf(req);
                    const pass = new URL(req.url, 'http://localhost').searchParams.get('page');
                    // From source, so that the list is the page's own, and is there before a page is.
                    const { ChartControl, CONTROL_GUIDE } = await server.ssrLoadModule('/@fs' + new URL('../packages/vela-agent/src/index.ts', import.meta.url).pathname);
                    const reply = await answer(message, { guide: CONTROL_GUIDE, specs: new ChartControl({ chart: () => null }).specs(), call: (name, args) => call(pass, name, args) });
                    if (reply) send(200, reply);
                    else send(202);
                } catch (err) {
                    send(400, { jsonrpc: '2.0', id: null, error: { code: -32700, message: err instanceof Error ? err.message : String(err) } });
                }
            });
        },
    };
}
