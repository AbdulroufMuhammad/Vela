// One answer of the analyst as it arrives: its text, the steps it takes, its conclusion.
import { createAiMessage, type AiMessageHandle } from '@luxalgo/vela-ui/ai-message';
import { createAiReasoning, type AiReasoningHandle } from '@luxalgo/vela-ui/ai-reasoning';
import { createAiResponse, type AiResponseHandle } from '@luxalgo/vela-ui/ai-response';
import { createAiShimmer, type AiShimmerHandle } from '@luxalgo/vela-ui/ai-shimmer';
import { createAiTool, type AiToolHandle } from '@luxalgo/vela-ui/ai-tool';
import { createDisclosure, type Disclosure } from '@luxalgo/vela-ui/disclosure';
import { h } from '@luxalgo/vela-ui/h';
import { iconEl } from '@luxalgo/vela-ui/icons';
import type { Conclusion } from '../tools';
import { conclusionCard } from './card';
import { stepOf } from './steps';

/** What an analyst reports while it answers, whichever model and program is behind it. */
export type AnswerEvent =
    | { type: 'start'; session?: string; model?: string; twelvedata?: string }
    | { type: 'text' | 'thinking'; text: string }
    | { type: 'call'; id: string; name: string; args: unknown }
    | { type: 'result'; id: string; ok: boolean; text: string; image?: string }
    | { type: 'end'; ok: boolean; note?: string; stopped?: boolean };

export interface AnswerOptions {
    /** Names the market a conclusion is about, read when it arrives. */
    market(): string;
    /** Shown above the answer when it is not the chat's own. */
    title?: string;
}

const parse = (text: string): unknown => {
    try {
        return JSON.parse(text);
    } catch {
        return text;
    }
};

export class Answer {
    readonly message: AiMessageHandle;
    conclusion: Conclusion | null = null;
    /** The conclusion's card, to bring into view. */
    card: HTMLElement | null = null;
    /** All the text of the answer, for the copy button. */
    text = '';
    private response: AiResponseHandle | null = null;
    private reasoning: AiReasoningHandle | null = null;
    private steps: { list: HTMLElement; label: HTMLElement; fold: Disclosure; count: number } | null = null;
    private readonly calls = new Map<string, { tool: string; view: AiToolHandle }>();
    private readonly status: AiShimmerHandle;

    constructor(private readonly options: AnswerOptions) {
        this.message = createAiMessage({ from: 'assistant' });
        if (options.title) this.message.append(h('div', { slot: 'analyst-note', text: options.title }));
        this.status = createAiShimmer({ text: 'Thinking…' });
        this.message.append(this.status.el);
    }

    on(e: AnswerEvent): void {
        if (e.type === 'text') {
            this.reasoning = this.endReasoning();
            this.steps = this.endSteps();
            if (!this.response) this.put((this.response = createAiResponse({ streaming: true })).el);
            this.response.append(e.text);
            this.text += e.text;
            this.status.el.hidden = true;
        } else if (e.type === 'thinking') {
            this.response = this.endResponse();
            this.steps = this.endSteps();
            if (!this.reasoning) this.put((this.reasoning = createAiReasoning({ streaming: true, defaultOpen: false })).el);
            this.reasoning.append(e.text);
            this.status.el.hidden = true;
        } else if (e.type === 'call') {
            this.response = this.endResponse();
            this.reasoning = this.endReasoning();
            const step = stepOf(e.name, e.args);
            const view = createAiTool({ name: step.title, icon: step.icon, state: 'running', input: e.args });
            this.calls.set(e.id, { tool: step.tool, view });
            this.list().append(view.el);
            this.say(`${step.title}…`);
        } else if (e.type === 'result') {
            const call = this.calls.get(e.id);
            if (!call) return;
            if (!e.ok) call.view.setError(e.text || 'Failed.');
            else if (e.image) call.view.setOutput(h('img', { slot: 'analyst-shot', attrs: { src: e.image, alt: 'The chart as the analyst saw it' } }));
            else call.view.setOutput(parse(e.text));
            if (e.ok && call.tool === 'finish') this.conclude(parse(e.text) as Conclusion);
            this.say('Thinking…');
        } else if (e.type === 'end') this.end(e);
    }

    private conclude(c: Conclusion): void {
        this.conclusion = c;
        this.steps = this.endSteps();
        this.text += `${this.text ? '\n\n' : ''}${c.bias}, ${Math.round(c.confidence * 100)}% confident. ${c.summary}\nWrong if: ${c.invalidation}\n\n`;
        this.put((this.card = conclusionCard(c, this.options.market())));
    }

    private end({ ok, note, stopped }: Extract<AnswerEvent, { type: 'end' }>): void {
        this.response = this.endResponse();
        this.reasoning = this.endReasoning();
        this.steps = this.endSteps();
        this.status.destroy();
        this.status.el.remove();
        for (const { view } of this.calls.values()) if (view.state === 'running') view.setError('It ended before this was done.');
        if (stopped) this.message.append(h('div', { slot: 'analyst-note', text: 'Stopped.' }));
        else if (!ok) this.message.append(h('div', { slot: 'analyst-note', data: { bad: '' }, attrs: { role: 'alert' } }, createAiResponse({ text: note ?? 'Something went wrong.' }).el));
    }

    /** New parts go above the line that says what is happening now. */
    private put(el: HTMLElement): void {
        if (this.status.el.parentElement) this.status.el.before(el);
        else this.message.append(el);
    }

    private say(text: string): void {
        this.status.setText(text);
        this.status.el.hidden = false;
    }

    /** The open group of steps; text between two steps starts a new one. */
    private list(): HTMLElement {
        if (!this.steps) {
            const label = h('span');
            const trigger = h('button', { attrs: { type: 'button' } }, label, iconEl('chevron-down'));
            const list = h('div');
            const root = h('div', { slot: 'analyst-steps' }, trigger, list);
            const fold = createDisclosure({ root, trigger, content: list, defaultOpen: true });
            this.put(root);
            this.steps = { list, label, fold, count: 0 };
        }
        this.steps.count += 1;
        this.steps.label.textContent = `${this.steps.count} ${this.steps.count === 1 ? 'step' : 'steps'}`;
        return this.steps.list;
    }

    /** Open while the steps are taken, folded once there is an answer to read. */
    private endSteps(): null {
        this.steps?.fold.setOpen(false);
        return null;
    }

    private endResponse(): null {
        this.response?.setStreaming(false);
        return null;
    }

    private endReasoning(): null {
        this.reasoning?.setStreaming(false);
        return null;
    }
}
