// The analyst's chat as a side panel of the chart: it sends what the user asks to a backend and
// shows the answer. Which model answers, and where it runs, is the backend's matter.
import type { SidePanelDescriptor, SidePanelHeader, WidgetContext } from '@luxalgo/vela/plugin';
import { createAiActions } from '@luxalgo/vela-ui/ai-actions';
import { createAiConversation } from '@luxalgo/vela-ui/ai-conversation';
import { ensureAiIcons } from '@luxalgo/vela-ui/ai-icons';
import { createAiMessage } from '@luxalgo/vela-ui/ai-message';
import { createAiModelSelector, type AiModel } from '@luxalgo/vela-ui/ai-model-selector';
import { createAiPromptInput } from '@luxalgo/vela-ui/ai-prompt-input';
import { createAiSuggestions } from '@luxalgo/vela-ui/ai-suggestions';
import { createButton } from '@luxalgo/vela-ui/button';
import { disposeWithin } from '@luxalgo/vela-ui/dispose';
import { h } from '@luxalgo/vela-ui/h';
import { iconEl } from '@luxalgo/vela-ui/icons';
import type { Turn } from '../control';
import type { TrackRecord } from '../record';
import { Answer, type AnswerEvent } from './answer';
import { recordView } from './record';
import { timeframeName } from './steps';
import { injectPanelStyles } from './styles';

export type { AnswerEvent } from './answer';

export interface AnalystBackend {
    /** Answer one message. `session` continues an earlier one. The last event is one `end`. */
    ask(request: { text: string; model: string; session?: string }, onEvent: (event: AnswerEvent) => void): { stop(): void };
}

export interface AnalystPanelOptions {
    backend: AnalystBackend;
    models: readonly AiModel[];
    /** The model picked to start with, by its id. */
    model: string;
    onModel?(id: string): void;
    /** A new turn begins: what the analyst does to the chart from here on belongs to it. */
    begin(): Turn;
    /** Past calls and how they went, as a second view of the panel. */
    record?: TrackRecord;
}

export interface AnalystPanel {
    descriptor: SidePanelDescriptor;
    /** Whether an answer is on its way. */
    readonly working: boolean;
    /** Show the work of an agent that is not the chat's own, a Claude Code in a terminal. */
    outside(event: AnswerEvent): void;
}

const FIRST = ['Analyze this chart', 'Is there a trade here?', 'Mark the key levels', 'What do the higher timeframes say?'];
/** How to sign Claude in to Twelve Data, which only the person can do. The chart's own prices do not need it. */
const signInNote = (): HTMLElement =>
    h(
        'div',
        { slot: 'analyst-note' },
        'This answer has no news, earnings or fundamentals, because Twelve Data is not signed in for Claude. To sign in, open a terminal in the project folder, run ',
        h('code', { text: 'claude' }),
        ' once and approve its servers, then run ',
        h('code', { text: 'claude mcp login twelvedata' }),
        '.',
    );

export function analystPanel(options: AnalystPanelOptions): AnalystPanel {
    let working = false;
    let mounted: { outside(event: AnswerEvent): void } | null = null;
    return {
        descriptor: {
            id: 'analyst',
            title: 'Analyst',
            icon: 'ai-sparkle',
            order: 0,
            width: 380,
            minWidth: 300,
            maxWidth: 640,
            resizable: true,
            mount(ctx, body, header) {
                const chat = mountChat(ctx, body, header, options, (on) => (working = on));
                mounted = chat;
                return { destroy: chat.destroy };
            },
        },
        get working() {
            return working;
        },
        outside: (event) => mounted?.outside(event),
    };
}

function mountChat(ctx: WidgetContext, body: HTMLElement, header: SidePanelHeader, options: AnalystPanelOptions, setWorking: (on: boolean) => void) {
    ensureAiIcons();
    injectPanelStyles(body.ownerDocument);
    Object.assign(body.style, { padding: '0', overflow: 'hidden' });

    let model = options.model;
    let session: string | undefined;
    let run: { stop(): void } | null = null;
    let guest: Answer | null = null;
    /** Said once, after the answer that found it out. */
    let signIn: '' | 'due' | 'told' = '';

    const conversation = createAiConversation({
        label: 'Chat with the analyst',
        empty: { icon: 'ai-sparkle', title: 'Your market analyst', description: 'It reads the chart, draws what it finds, and tells you what would prove it wrong.' },
    });
    const suggestions = createAiSuggestions({ items: FIRST, layout: 'scroll', onSelect: (text) => send(text) });
    const picker = createAiModelSelector({
        models: options.models,
        defaultValue: model,
        host: ctx.host,
        logo: () => iconEl('ai-sparkle'),
        onValueChange: (id) => {
            model = id;
            options.onModel?.(id);
        },
    });
    const feed = h('span', { slot: 'analyst-feed', attrs: { hidden: true } });
    const prompt = createAiPromptInput({
        placeholder: 'Ask about this market…',
        files: false,
        tools: [picker.el, feed],
        onSubmit: ({ text }) => send(text),
        onStop: () => run?.stop(),
    });
    const changes = h('div', { slot: 'analyst-changes', attrs: { hidden: true, role: 'status' } });
    const root = h('div', { slot: 'analyst' }, conversation.el, h('div', { slot: 'analyst-foot' }, changes, suggestions.el, prompt.el));
    body.append(root);

    const fresh = createButton({ icon: 'plus', label: 'New chat', size: 'icon-sm', variant: 'ghost', onClick: () => restart() });
    const past = options.record && createButton({ icon: 'clock', label: 'Track record', size: 'icon-sm', variant: 'ghost', onClick: () => turnTo(!record) });
    header.slot.append(h('span', { style: 'flex:1' }), ...(past ? [past.el] : []), fresh.el);
    let record: ReturnType<typeof recordView> | null = null;

    /** Show the track record in place of the chat, or the chat again. */
    function turnTo(on: boolean): void {
        if (!options.record || !past || on === Boolean(record)) return;
        record?.destroy();
        record = on ? recordView(options.record) : null;
        root.hidden = on;
        if (record) body.append(record.el);
        past.el.toggleAttribute('data-analyst-on', on);
        past.el.setAttribute('aria-pressed', String(on));
        header.setTitle(on ? 'Track record' : 'Analyst');
    }

    const market = (): string => `${ctx.symbol} · ${timeframeName(ctx.timeframe)}`;

    function restart(): void {
        turnTo(false);
        run?.stop();
        run = null;
        session = undefined;
        guest = null;
        offer(null);
        conversation.clear();
        suggestions.setItems(FIRST);
        idle('ready');
        prompt.focus();
    }

    function idle(status: 'ready' | 'error'): void {
        setWorking(false);
        prompt.setStatus(status);
        suggestions.el.hidden = false;
    }

    function send(text: string): void {
        if (run || !text.trim()) return;
        offer(null);
        guest?.on({ type: 'end', ok: true });
        guest = null;
        setWorking(true);
        suggestions.el.hidden = true;
        prompt.setStatus('submitted');
        conversation.append(createAiMessage({ from: 'user', content: text }).el);
        const answer = new Answer({ market });
        conversation.append(answer.message.el);
        const turn = options.begin();
        const started = { stop: () => {} };
        run = started;
        const { stop } = options.backend.ask({ text, model, session }, (event) => {
            // A new chat has taken over: what the old answer still says has no place to go.
            if (run !== started) return;
            if (event.type === 'start') {
                session = event.session ?? session;
                source(event.twelvedata);
                prompt.setStatus('streaming');
            }
            answer.on(event);
            if (event.type !== 'end') return;
            run = null;
            finish(answer, turn);
            idle(event.ok || event.stopped ? 'ready' : 'error');
        });
        started.stop = stop;
    }

    function finish(answer: Answer, turn: Turn): void {
        const { conclusion, text } = answer;
        offer(turn);
        if (signIn === 'due') {
            signIn = 'told';
            answer.message.append(signInNote());
        }
        if (text) answer.message.setActions(createAiActions({ host: ctx.host, items: [{ id: 'copy', icon: 'clone', label: 'Copy', copy: () => text.trim() }] }).el);
        if (conclusion) suggestions.setItems([conclusion.idea ? 'What would make this idea fail?' : 'What would you wait for?', 'Does the timeframe above agree?', 'Explain it simply']);
        // The answer grew past the panel: start reading at its conclusion, not at its end.
        if (answer.card) requestAnimationFrame(() => answer.card?.scrollIntoView({ block: 'start' }));
    }

    /** Ask whether the last answer's changes stay. Asked no more once the chat moves on. */
    function offer(turn: Turn | null): void {
        const count = turn?.changes() ?? 0;
        changes.hidden = count === 0;
        if (!turn || count === 0) return;
        const say = (text: string): void => void changes.replaceChildren(h('span', { text }));
        changes.replaceChildren(
            h('span', { text: `${count} ${count === 1 ? 'change' : 'changes'} on the chart` }),
            createButton({ text: 'Discard', size: 'sm', variant: 'ghost', onClick: () => void turn.discard().then(() => say('Taken back. The chart is as it was.')) }).el,
            createButton({ text: 'Keep', size: 'sm', variant: 'secondary', onClick: () => offer(null) }).el,
        );
    }

    function source(state: string | undefined): void {
        const on = state === 'connected';
        feed.hidden = !state;
        feed.textContent = on ? 'News on' : 'News off';
        feed.toggleAttribute('data-on', on);
        signIn ||= state === 'needs-auth' ? 'due' : '';
    }

    function outside(event: AnswerEvent): void {
        if (event.type === 'call' && !guest) {
            guest = new Answer({ market, title: 'From Claude Code in your terminal' });
            conversation.append(guest.message.el);
        }
        guest?.on(event);
        if (guest?.conclusion && event.type === 'result') {
            guest.on({ type: 'end', ok: true });
            guest = null;
        }
    }

    return {
        outside,
        destroy() {
            run?.stop();
            run = null;
            record?.destroy();
            disposeWithin(root);
            root.remove();
            past?.el.remove();
            fresh.el.remove();
        },
    };
}
