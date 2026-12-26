// The analyst's track record, in a file on this computer (`.vela/calls.jsonl`, which git ignores):
// one line per saved call. A call saved again gets a new line, and the last one counts, so two
// open pages never overwrite each other's.
import { appendFileSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isLoopback } from './vela-mcp.mjs';

const FILE = fileURLToPath(new URL('../.vela/calls.jsonl', import.meta.url));
const MAX_LENGTH = 20_000;

export function readCalls(file = FILE) {
    let text;
    try {
        text = readFileSync(file, 'utf8');
    } catch (err) {
        if (err.code === 'ENOENT') return [];
        throw err;
    }
    const calls = new Map();
    for (const line of text.split('\n')) {
        try {
            const call = JSON.parse(line);
            if (call?.id) calls.set(call.id, call);
        } catch {
            // Empty, or cut off when the computer went down: the others are still good.
        }
    }
    return [...calls.values()];
}

export function saveCall(call, file = FILE) {
    const line = JSON.stringify(call);
    if (typeof call?.id !== 'string' || line.length > MAX_LENGTH) return false;
    mkdirSync(dirname(file), { recursive: true });
    appendFileSync(file, `\n${line}\n`); // apart from a line cut off before it
    return true;
}

export function trackRecord() {
    return {
        name: 'track-record',
        apply: 'serve',
        configureServer(server) {
            const own = (client) => isLoopback(client.socket?._socket?.remoteAddress);
            server.ws.on('record:load', (_data, client) => own(client) && client.send('record:all', readCalls()));
            server.ws.on('record:save', (call, client) => own(client) && saveCall(call));
        },
    };
}
