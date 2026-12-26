// Milestone 3.2: a chat message runs Claude Code with the chart's tools and nothing else.
import { describe, expect, it } from 'vitest';
import { ANALYST_PROMPT, ChartControl } from '../src';
// @ts-expect-error -- the playground's server end, plain JavaScript
import { argsFor, ask, twelveData } from '../../../scripts/claude-analyst.mjs';
// @ts-expect-error -- a test helper, plain JavaScript
import { fakeClaude } from './claude.mjs';

type Event = { type: string; [k: string]: unknown };

function run(text: string, options: object = {}, command: string = fakeClaude.command) {
    const events: Event[] = [];
    const dir = fakeClaude.folder();
    let stop = (): void => {};
    const done = new Promise<void>((resolve) => {
        ({ stop } = ask({ text, prompt: 'P', servers: { vela: { url: 'u' } }, ...options }, (e: Event) => {
            events.push(e);
            if (e.type === 'end') setTimeout(resolve, 60); // room for an event that must not follow
        }, { command, dir }));
    });
    return { events, done, stop: () => stop(), dir };
}
const pairs = (args: string[]): Record<string, string | undefined> => Object.fromEntries(args.map((a, i) => [a, args[i + 1]]));

describe('what Claude is started with', () => {
    it('the chart and Twelve Data, and none of its own tools or the person\'s settings', () => {
        const flags = pairs(argsFor({ model: 'opus' }));
        expect(flags).toMatchObject({ '--tools': '', '--allowedTools': 'mcp__vela,mcp__twelvedata', '--setting-sources': '', '--model': 'opus' });
        expect(argsFor({})).toContain('--strict-mcp-config');
        expect(argsFor({}).join(' ')).not.toMatch(/dangerously|bypass|--resume|--model/);
    });

    it('a follow-up resumes its session; a value that is none is not passed on', () => {
        const session = '00000000-0000-4000-8000-000000000001';
        expect(pairs(argsFor({ session }))['--resume']).toBe(session);
        expect(argsFor({ session: '--dangerously-skip-permissions', model: 'x; rm -rf' })).toEqual(argsFor({}));
    });

    it('every tool its prompt names exists', () => {
        const known = new ChartControl({ chart: () => null }).tools;
        const named = ANALYST_PROMPT.match(/\b[a-z]+_[a-z_]+\b/g)!.filter((n) => !['hard_to_read', 'after_close'].includes(n));
        expect(named.length).toBeGreaterThan(8);
        for (const n of named) expect([...known.keys()]).toContain(n);
        for (const n of ['draw', 'finish', 'screenshot']) expect([...known.keys()]).toContain(n);
    });

    it('Twelve Data comes from .mcp.json, so that one sign-in serves both', () => {
        expect(twelveData(fakeClaude.repo)).toEqual({ twelvedata: { type: 'http', url: 'https://mcp.twelvedata.com/mcp' } });
        expect(twelveData('/nowhere')).toEqual({});
    });
});

describe('what the chat hears', () => {
    it('text, steps, their results and pictures, in order, however the output is cut', async () => {
        const { events, done, dir } = run('hello');
        await done;
        expect(events).toEqual([
            { type: 'start', session: '00000000-0000-4000-8000-000000000001', model: 'some-model', twelvedata: 'needs-auth' },
            { type: 'thinking', text: 'Hm' },
            { type: 'text', text: 'Ну 📈' },
            { type: 'call', id: 't1', name: 'mcp__vela__get_market', args: { a: 1 } },
            { type: 'result', id: 't1', ok: true, text: '{"x":1}' },
            { type: 'result', id: 't2', ok: false, text: 'No.' },
            { type: 'result', id: 't3', ok: true, text: '', image: 'data:image/png;base64,QUJD' },
            { type: 'end', ok: true },
        ]);
        expect(fakeClaude.files(dir)).toEqual(['prompt.txt']); // the pass to the page is gone
    });

    it('two pages at once each keep their own way back', async () => {
        const dir = fakeClaude.folder();
        const urls = await Promise.all(
            ['a', 'b'].map((url) => new Promise((resolve) => {
                let text = '';
                ask({ text: 'config', prompt: 'P', servers: { vela: { url } } }, (e: Event) => (e.type === 'text' ? (text += e.text) : e.type === 'end' && resolve(text)), { command: fakeClaude.command, dir });
            })),
        );
        expect(urls).toEqual(['a', 'b']);
    });

    it('stops at once, and says that it was stopped', async () => {
        const { events, done, stop } = run('wait');
        await expect.poll(() => events.length, { timeout: 4000 }).toBe(1);
        stop();
        await done;
        expect(events.slice(1)).toEqual([{ type: 'end', ok: false, stopped: true }]);
    });

    it.each([
        ['signed out', undefined, 'not signed in'],
        ['crash', undefined, 'Something broke'],
        ['hello', '/no/such/claude', 'not installed'],
    ])('explains "%s"', async (text, command, note) => {
        const { events, done } = run(text, {}, command);
        await done;
        expect(events.filter((e) => e.type === 'end')).toEqual([{ type: 'end', ok: false, note: expect.stringContaining(note) }]);
    });
});
