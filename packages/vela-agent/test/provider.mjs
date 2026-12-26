// A model provider on localhost, for the adapters' tests. Plain JavaScript: the repo carries no
// Node type declarations.
import { createServer } from 'node:http';

let server = null;

/**
 * Answers each request with the next of `answers`, the last one from then on.
 * @param {...(res: any) => unknown} answers
 * @returns {Promise<{ url: string, seen: Array<{ url: string, headers: object, body: any }> }>}
 */
export async function provider(...answers) {
    const seen = [];
    server = createServer((req, res) => {
        let body = '';
        req.on('data', (d) => (body += d));
        req.on('end', () => {
            seen.push({ url: req.url, headers: req.headers, body: JSON.parse(body) });
            void answers[Math.min(seen.length, answers.length) - 1](res);
        });
    });
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    return { url: `http://127.0.0.1:${server.address().port}`, seen };
}

export function closeProvider() {
    server?.closeAllConnections();
    server?.close();
    server = null;
}

/**
 * Sends the text in pieces of `size` bytes, cutting through lines and through characters.
 * @param {string} text
 * @param {number} [size]
 * @returns {(res: any) => Promise<void>}
 */
export function stream(text, size = 1e9) {
    return async (res) => {
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        const bytes = Buffer.from(text);
        for (let i = 0; i < bytes.length; i += size) {
            res.write(bytes.subarray(i, i + size));
            if (size < 1000) await new Promise((r) => setImmediate(r));
        }
        res.end();
    };
}
