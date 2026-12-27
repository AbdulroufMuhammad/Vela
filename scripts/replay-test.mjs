// The replay test's server end: results in a file on this computer (`.vela/replay.jsonl`, which git
// ignores), what the analyst did in each case beside it, and the limit on how many analyses a test
// may spend of the owner's Claude plan. The page asks; this end counts.
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isLoopback } from './vela-mcp.mjs';

const FOLDER = fileURLToPath(new URL('../.vela', import.meta.url));
const CASE = /^[A-Za-z0-9.-]{1,60}$/;
const MAX_LENGTH = 30_000;
/** More analyses than this take a change here, on purpose. */
export const LIMIT = 40;

export class ReplayLedger {
    constructor(folder = process.env.VELA_REPLAY || FOLDER, limit = LIMIT) {
        this.folder = folder;
        this.limit = limit;
        this.running = new Set();
        /** What each running case did so far. */
        this.steps = new Map();
    }

    /** By case: when it was begun, and its result once there is one. */
    read() {
        let text = '';
        try {
            text = readFileSync(join(this.folder, 'replay.jsonl'), 'utf8');
        } catch (err) {
            if (err.code !== 'ENOENT') throw err;
        }
        const cases = new Map();
        for (const line of text.split('\n')) {
            try {
                const row = JSON.parse(line);
                if (row?.id) cases.set(row.id, { ...cases.get(row.id), ...row });
            } catch {
                // Empty, or cut off when the computer went down.
            }
        }
        return cases;
    }

    append(row) {
        mkdirSync(this.folder, { recursive: true });
        appendFileSync(join(this.folder, 'replay.jsonl'), `\n${JSON.stringify(row)}\n`);
    }

    /** Take a place for a case; the reason when there is none. */
    admit(id) {
        if (!CASE.test(String(id))) return 'That is not a case of the test.';
        const begun = this.read();
        // A second try could be picked for its result.
        if (begun.has(id) || this.running.has(id)) return 'This case was already analyzed.';
        const waiting = [...this.running].filter((r) => !begun.has(r)).length;
        if (begun.size + waiting >= this.limit) return `The test has used its ${this.limit} analyses.`;
        this.running.add(id);
        this.steps.set(id, []);
        return null;
    }

    /** Follow a case. It counts from its first step on: one that never got that far cost nothing. */
    hear(id, event) {
        const steps = this.steps.get(id);
        if (!steps) return;
        if (event.type === 'call' && !steps.some((e) => e.type === 'call')) this.append({ id, begun: Date.now() });
        if (event.type !== 'thinking') steps.push(event.image ? { ...event, image: '(picture)' } : event);
        if (event.type !== 'end') return;
        mkdirSync(join(this.folder, 'replay'), { recursive: true });
        writeFileSync(join(this.folder, 'replay', `${id}.json`), JSON.stringify(steps));
        this.running.delete(id);
        this.steps.delete(id);
    }

    save(result) {
        if (!CASE.test(String(result?.id)) || JSON.stringify(result).length > MAX_LENGTH) return false;
        const known = this.read().get(result.id);
        if (!known || known.said || known.failed) return false; // the first answer stands
        this.append(result);
        return true;
    }
}

export function replayTest() {
    const ledger = new ReplayLedger();
    return {
        name: 'replay-test',
        apply: 'serve',
        api: ledger,
        configureServer(server) {
            const own = (client) => isLoopback(client.socket?._socket?.remoteAddress);
            const tell = (client) => client.send('replay:all', { cases: [...ledger.read().values()], limit: ledger.limit });
            server.ws.on('replay:load', (_data, client) => own(client) && tell(client));
            server.ws.on('replay:save', (result, client) => {
                if (!own(client)) return;
                ledger.save(result);
                tell(client);
            });
        },
    };
}
