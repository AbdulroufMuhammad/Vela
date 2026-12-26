// The playground's relay to Twelve Data: the key stays on this side, and only this computer's pages use it.
import { describe, expect, it } from 'vitest';
// @ts-expect-error -- the playground server's own part, plain JavaScript
import { keyFrom, relay } from '../scripts/twelve-data.mjs';
// @ts-expect-error -- needs Node's file system, plain JavaScript
import { withEnvFile } from './env-file.mjs';

type Sent = { url: string; headers?: Record<string, string> };
const page = (url: string, over: object = {}): object => ({ method: 'GET', url, headers: { 'sec-fetch-site': 'same-origin' }, socket: { remoteAddress: '127.0.0.1' }, ...over });

function upstream(body: object, status = 200): { sent: Sent[]; get: (url: string, o: { headers?: Record<string, string> }) => Promise<unknown> } {
    const sent: Sent[] = [];
    return { sent, get: (url, o) => (sent.push({ url, headers: o.headers }), Promise.resolve({ status, json: () => Promise.resolve(body), text: () => Promise.resolve(JSON.stringify(body)) })) };
}

describe('the Twelve Data relay', () => {
    it('puts the key on what costs credits, and on nothing else', async () => {
        const up = upstream({ values: [] });
        expect(await relay(page('/time_series?symbol=EUR%2FUSD&apikey=theirs'), { key: 'mine', get: up.get })).toEqual({ code: 200, body: '{"values":[]}' });
        await relay(page('/stocks?mic_code=XNYS'), { key: 'mine', get: up.get });
        expect(up.sent).toEqual([
            { url: 'https://api.twelvedata.com/time_series?symbol=EUR%2FUSD', headers: { authorization: 'apikey mine' } },
            { url: 'https://api.twelvedata.com/stocks?mic_code=XNYS', headers: undefined },
        ]);
    });

    it('passes a refusal on as it is', async () => {
        const up = upstream({ code: 429, message: 'out of credits' }, 429);
        expect(await relay(page('/time_series?symbol=AAPL'), { key: 'k', get: up.get })).toEqual({ code: 429, body: '{"code":429,"message":"out of credits"}' });
    });

    it('answers no other site, no other computer and no other path', async () => {
        const up = upstream({});
        for (const req of [
            page('/time_series', { headers: { 'sec-fetch-site': 'cross-site' } }),
            page('/time_series', { socket: { remoteAddress: '192.168.1.20' } }),
            page('/time_series', { method: 'POST' }),
        ]) expect((await relay(req, { key: 'k', get: up.get })).code).toBe(403);
        for (const url of ['/api_usage', '/../time_series/x', '/constructor']) expect((await relay(page(url), { key: 'k', get: up.get })).code).toBe(404);
        expect(up.sent).toEqual([]);
    });

    it('says whether the key works and what its plan allows', async () => {
        const status = async (key: string | null, body: object = {}): Promise<object> => JSON.parse((await relay(page('/status'), { key, get: upstream(body).get })).body);
        expect(await status(null)).toMatchObject({ ready: false, why: expect.stringContaining('.env.local') });
        expect(await status('k', { code: 401, message: 'incorrect key', status: 'error' })).toEqual({ ready: false, why: 'incorrect key' });
        expect(await status('k', { plan_limit: 55 })).toEqual({ ready: true, creditsPerMinute: 55 });
        const down = await relay(page('/status'), { key: 'k', get: () => Promise.reject(new Error('offline')) });
        expect(down).toMatchObject({ code: 502, body: expect.stringContaining('offline') });
    });

    it('reads the key from .env.local', () => {
        withEnvFile('TWELVE_DATA_API_KEY', (root: string, write: (text: string) => void) => {
            expect(keyFrom(root)).toBeNull();
            write('TWELVE_DATA_API_KEY= abc \nOTHER=1\n');
            expect(keyFrom(root)).toBe('abc');
        });
        expect.assertions(2);
    });
});
