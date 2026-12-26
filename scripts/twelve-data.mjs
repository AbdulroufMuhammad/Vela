// Twelve Data for the playground's pages. The API key stays in this process: it is read from
// `.env.local`, which git ignores, and put on the requests a page sends to /twelvedata.
import { fileURLToPath } from 'node:url';
import { loadEnv } from 'vite';
import { isLoopback } from './vela-mcp.mjs';

const API = 'https://api.twelvedata.com';
/** What a page may ask for, and whether it costs credits. The lists are open to everyone. */
const PAID = { time_series: true, stocks: false, etfs: false, forex_pairs: false, commodities: false };
const FREE_PLAN = 8;
const ROOT = fileURLToPath(new URL('..', import.meta.url));

export const keyFrom = (root = ROOT) => loadEnv('development', root, 'TWELVE_DATA_').TWELVE_DATA_API_KEY?.trim() || null;

/** Only this computer's own pages: a request spends the owner's credits. */
function allowed(req) {
    return req.method === 'GET' && isLoopback(req.socket?.remoteAddress) && ['same-origin', 'none', undefined].includes(req.headers['sec-fetch-site']);
}

/** Answers one request for a path below /twelvedata: `{ code, body }`. */
export async function relay(req, { key, get = fetch } = {}) {
    const refuse = (code, message) => ({ code, body: JSON.stringify({ code, message, status: 'error' }) });
    if (!allowed(req)) return refuse(403, 'Only pages of this computer may ask.');
    const url = new URL(req.url, 'http://local');
    const path = url.pathname.slice(1);
    const headers = key ? { authorization: `apikey ${key}` } : {};
    try {
        if (path === 'status') {
            if (!key) return { code: 200, body: JSON.stringify({ ready: false, why: 'No key. Put TWELVE_DATA_API_KEY=… in .env.local.' }) };
            const usage = await (await get(`${API}/api_usage`, { headers })).json();
            if (usage.status === 'error') return { code: 200, body: JSON.stringify({ ready: false, why: usage.message }) };
            return { code: 200, body: JSON.stringify({ ready: true, creditsPerMinute: usage.plan_limit || FREE_PLAN }) };
        }
        if (!Object.hasOwn(PAID, path)) return refuse(404, 'Not offered here.');
        if (PAID[path] && !key) return refuse(401, 'No Twelve Data key is set.');
        url.searchParams.delete('apikey');
        const res = await get(`${API}/${path}?${url.searchParams}`, PAID[path] ? { headers } : {});
        return { code: res.status, body: await res.text() };
    } catch (err) {
        return refuse(502, `Twelve Data cannot be reached (${err.cause?.code ?? err.message}).`);
    }
}

export function twelveDataApi() {
    return {
        name: 'twelve-data-api',
        apply: 'serve',
        configureServer(server) {
            server.middlewares.use('/twelvedata', async (req, res) => {
                // Read each time, so that a key just added works on the next reload.
                const { code, body } = await relay(req, { key: keyFrom() });
                res.writeHead(code, { 'content-type': 'application/json', 'cache-control': 'no-store' });
                res.end(body);
            });
        },
    };
}
