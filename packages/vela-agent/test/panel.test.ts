// @vitest-environment jsdom
// Milestone 3.3: the chat shows an answer as it arrives, and lets the user take its changes back.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { SidePanelHeader, WidgetContext } from '@luxalgo/vela/plugin';
import { analystPanel, type AnswerEvent } from '../src/panel';
import { stepOf } from '../src/panel/steps';

const DONE = { bias: 'bearish', confidence: 0.58, summary: 'Down.', invalidation: 'Above 520', levels: [{ price: 435.1, role: 'support' }, { price: 520.4, role: 'resistance', note: 'Top' }] };
const IDEA = { direction: 'short', entry: 500, stop: 520, target: 440, reason: 'Because.' };

let body: HTMLElement;
let slot: HTMLElement;
let asked: Array<{ text: string; model: string; session?: string }>;
let emit: (e: AnswerEvent) => void;
const stop = vi.fn();
const setTitle = vi.fn();
const discard = vi.fn(() => Promise.resolve());
let count = 0;
let panel: ReturnType<typeof analystPanel>;

beforeEach(() => {
    vi.clearAllMocks();
    document.body.replaceChildren();
    Element.prototype.scrollIntoView ??= () => {};
    const host = document.createElement('div');
    body = document.createElement('div');
    slot = document.createElement('div');
    host.append(slot, body);
    document.body.append(host);
    asked = [];
    count = 0;
    panel = analystPanel({
        models: [{ id: 'opus', name: 'Opus' }],
        model: 'opus',
        begin: () => ({ changes: () => count, discard }),
        backend: {
            ask: (request, onEvent) => {
                asked.push(request);
                emit = onEvent;
                return { stop };
            },
        },
    });
    panel.descriptor.mount({ host, symbol: 'BNBUSDT', timeframe: 'D' } as unknown as WidgetContext, body, { slot, setTitle } as unknown as SidePanelHeader);
});

const all = (name: string): HTMLElement[] => [...body.querySelectorAll<HTMLElement>(`[data-slot='${name}']`)];
const press = (text: string, root: ParentNode = body): void => [...root.querySelectorAll('button')].find((b) => b.textContent === text || b.getAttribute('aria-label') === text)!.click();
const finish = (value: object): void => {
    emit({ type: 'call', id: 'f', name: 'mcp__vela__finish', args: {} });
    emit({ type: 'result', id: 'f', ok: true, text: JSON.stringify(value) });
};

describe('an answer', () => {
    it('shows each step while it is taken, folds them for the text, and then the card', () => {
        press('Analyze this chart');
        expect(asked).toEqual([{ text: 'Analyze this chart', model: 'opus', session: undefined }]);
        expect(panel.working).toBe(true);
        emit({ type: 'start', session: 's-1' });
        emit({ type: 'call', id: '1', name: 'mcp__vela__market_structure', args: { timeframe: '240' } });
        expect(all('ai-shimmer')[0]!.textContent).toBe('Market structure · 4h…');
        emit({ type: 'result', id: '1', ok: true, text: '{"trend":"down"}' });
        emit({ type: 'call', id: '2', name: 'mcp__vela__draw', args: { drawings: [{}, {}] } });
        emit({ type: 'result', id: '2', ok: false, text: 'Nothing was drawn.' });
        expect(all('ai-tool').map((t) => [t.querySelector("[data-slot='ai-tool-name']")!.textContent, t.dataset.status])).toEqual([['Market structure · 4h', 'completed'], ['Drawing · 2 objects', 'error']]);
        finish({ ...DONE, idea: { ...IDEA, after_close: { side: 'below', price: 505 } }, strategy: { name: 'range edge', evidence: 'Won 12 of 20.' }, other_path: { when: 'A close above 520', then: 'Buy the retest.' } });
        const card = all('analyst-card')[0]!;
        expect(card.dataset.bias).toBe('bearish');
        for (const text of ['Bearish', '58% confident', 'BNBUSDT · 1D', 'short, 3.0 to 1', 'Above 520', 'Only after a candle closes below 505', '4.0% away', '12.0% away', 'Strategy: range edge', 'Won 12 of 20.', 'If it goes the other way', 'A close above 520', 'Buy the retest.']) expect(card.textContent).toContain(text);
        expect([...card.querySelectorAll('[data-role]')].map((e) => e.textContent)).toEqual(['520.4', '435.1']);
        emit({ type: 'text', text: 'And **so** on.' });
        emit({ type: 'end', ok: true });
        expect(all('ai-response')[0]!.querySelector('strong')!.textContent).toBe('so');
        expect(all('ai-shimmer')).toEqual([]);
        expect(panel.working).toBe(false);
    });

    it('a follow-up continues the session; a new chat does not, and hears no more of the old', () => {
        press('Analyze this chart');
        emit({ type: 'start', session: 's-1' });
        emit({ type: 'end', ok: true });
        press('Is there a trade here?');
        expect(asked[1]!.session).toBe('s-1');
        const old = emit;
        press('New chat', slot);
        expect(stop).toHaveBeenCalledOnce();
        expect(panel.working).toBe(false);
        old({ type: 'text', text: 'late' });
        expect(body.textContent).not.toContain('late');
        press('Mark the key levels');
        expect(asked[2]!.session).toBeUndefined();
    });

    it('explains a failure, and says when it was stopped', () => {
        press('Analyze this chart');
        emit({ type: 'start', session: 's-1' });
        emit({ type: 'call', id: '1', name: 'mcp__vela__draw', args: {} });
        press('Stop');
        expect(stop).toHaveBeenCalledOnce();
        emit({ type: 'end', ok: false, stopped: true });
        expect(all('analyst-note').map((n) => n.textContent)).toEqual(['Stopped.']);
        expect(all('ai-tool')[0]!.dataset.status).toBe('error');
        press('Analyze this chart');
        emit({ type: 'end', ok: false, note: 'Not signed in.' });
        expect(body.querySelector("[role='alert'][data-bad]")!.textContent).toContain('Not signed in.');
    });
});

describe('its changes', () => {
    const offered = (): string | null => (all('analyst-changes')[0]!.hidden ? null : all('analyst-changes')[0]!.textContent);
    const answer = (n: number): void => {
        press('Analyze this chart');
        count = n;
        emit({ type: 'end', ok: true });
    };

    it('are offered to keep or to take back, and only when there are any', async () => {
        answer(0);
        expect(offered()).toBeNull();
        answer(3);
        expect(offered()).toContain('3 changes');
        press('Keep');
        expect(offered()).toBeNull();
        expect(discard).not.toHaveBeenCalled();
        answer(1);
        press('Discard');
        await vi.waitFor(() => expect(offered()).toContain('Taken back'));
        expect(discard).toHaveBeenCalledOnce();
    });

    it('stay when the chat moves on', () => {
        answer(3);
        press('Is there a trade here?');
        expect(offered()).toBeNull();
        expect(discard).not.toHaveBeenCalled();
    });
});

describe('around the chat', () => {
    it('says once how to connect Twelve Data, and when it is connected', () => {
        for (let i = 0; i < 2; i += 1) {
            press('Analyze this chart');
            emit({ type: 'start', twelvedata: 'needs-auth' });
            emit({ type: 'end', ok: true });
        }
        expect(all('analyst-note').map((n) => [...n.querySelectorAll('code')].map((c) => c.textContent))).toEqual([['claude', 'claude mcp login twelvedata']]);
        expect(all('analyst-feed')[0]!.textContent).toBe('News off');
        press('Analyze this chart');
        emit({ type: 'start', twelvedata: 'connected' });
        expect(all('analyst-feed')[0]!.textContent).toBe('News on');
    });

    it('shows the work of an agent in a terminal under its own name', () => {
        panel.outside({ type: 'call', id: 'c1', name: 'draw', args: { drawings: [{}] } });
        panel.outside({ type: 'result', id: 'c1', ok: true, text: '{}' });
        expect(body.textContent).toContain('From Claude Code in your terminal');
        panel.outside({ type: 'call', id: 'c2', name: 'finish', args: {} });
        panel.outside({ type: 'result', id: 'c2', ok: true, text: JSON.stringify(DONE) });
        expect(all('analyst-card')).toHaveLength(1);
        expect(panel.working).toBe(false);
    });

    it('names a step from any server', () => {
        expect(stepOf('mcp__twelvedata__get_company_news', { symbol: 'AAPL' })).toMatchObject({ title: 'Twelve Data: company news · AAPL' });
        expect(stepOf('switch_market', { symbol: 'ETHUSDT', timeframe: '60' }).title).toBe('Switching market · ETHUSDT 1h');
    });
});
