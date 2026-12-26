// The track record as a view of the panel: what the analyst's calls were worth, and each of them.
import { createBadge } from '@luxalgo/vela-ui/badge';
import { createEmpty } from '@luxalgo/vela-ui/empty';
import { h } from '@luxalgo/vela-ui/h';
import { createTabs } from '@luxalgo/vela-ui/tabs';
import { HORIZON, likely, MOVE_ATR, stats, strategyOf, type Call, type TrackRecord } from '../record';
import { timeframeName } from './steps';

/** Fewer results than this say more about luck than about the analyst. */
const ENOUGH = 20;
const BIAS = { bullish: ['Bullish', 'up'], bearish: ['Bearish', 'down'], neutral: ['Neutral', 'secondary'] } as const;
const DIRECTION = { right: 'Right', wrong: 'Wrong', flat: 'Went nowhere', open: 'Open' } as const;
const IDEA = { target: 'target hit', stop: 'stopped out', expired: 'closed when time ran out', missed: 'never entered', waiting: 'waiting for the entry', running: 'entered, still open' } as const;

const percent = (v: number): string => `${Math.round(v * 100)}%`;
const signed = (r: number): string => `${r < 0 ? '−' : '+'}${Math.abs(r).toFixed(1)}R`;
const nameOf = (symbol: string): string => symbol.slice(symbol.indexOf(':') + 1);
const day = (ms: number): string => new Date(ms).toLocaleDateString('en-US', { month: 'short', day: 'numeric', ...(new Date(ms).getUTCFullYear() === new Date().getUTCFullYear() ? {} : { year: 'numeric' }), timeZone: 'UTC' });

type Kind = 'all' | 'live' | 'replay';

export function recordView(record: TrackRecord): { el: HTMLElement; destroy(): void } {
    let kind: Kind = 'all';
    const list = h('div', { slot: 'analyst-calls' });
    const tabs = createTabs({
        items: [
            { value: 'all', label: 'All' },
            { value: 'live', label: 'Live' },
            { value: 'replay', label: 'Replay' },
        ],
        defaultValue: kind,
        onValueChange: (v) => {
            kind = v as Kind;
            draw();
        },
    });
    const status = h('div', { slot: 'analyst-note', attrs: { role: 'status' } });
    const el = h('div', { slot: 'analyst-record' }, status, tabs.el, list);

    function draw(): void {
        const every = record.calls();
        tabs.el.hidden = !every.some((c) => c.replay) || every.every((c) => c.replay);
        const calls = tabs.el.hidden || kind === 'all' ? every : every.filter((c) => Boolean(c.replay) === (kind === 'replay'));
        const missing = [...record.missing].map(nameOf);
        status.hidden = !record.checking && missing.length === 0;
        status.textContent = record.checking ? 'Checking what the market did…' : `No prices for ${missing.join(', ')} right now, so those calls stay open.`;
        if (calls.length === 0) {
            list.replaceChildren(createEmpty({ icon: 'clock', title: 'No calls yet', description: 'Each analysis that ends with a conclusion is kept here and scored by what the market does next.' }).el);
            return;
        }
        list.replaceChildren(figures(calls), ...compared(calls, (c) => c.by), ...compared(calls.filter((c) => c.strategy), strategyOf), rules(), h('ul', {}, ...calls.map((c) => h('li', {}, row(c, record)))));
    }

    const stop = record.listen(draw);
    draw();
    void record.update();
    return {
        el,
        destroy() {
            stop();
            tabs.destroy();
            el.remove();
        },
    };
}

function figures(calls: readonly Call[]): HTMLElement {
    const s = stats(calls);
    const figure = (name: string, value: string, more: string, tone = ''): HTMLElement => h('div', {}, h('dt', { text: name }), h('dd', { data: { tone }, text: value }), h('dd', { text: more }));
    const [low, high] = likely(s.right, s.judged);
    const el = h(
        'dl',
        { slot: 'analyst-figures' },
        figure('Direction right', s.judged ? percent(s.right / s.judged) : '—', s.judged ? `${s.right} of ${s.judged}` : 'none settled'),
        figure('It had claimed', s.judged ? percent(s.confidence) : '—', 'on average'),
        figure('Trade ideas', s.trades ? signed(s.r) : '—', s.trades ? `${s.won} of ${s.trades} won` : 'none finished', s.trades ? (s.r >= 0 ? 'up' : 'down') : ''),
    );
    const note =
        s.judged < ENOUGH
            ? `Too early to judge: ${s.judged} of the ${ENOUGH} settled calls a first picture needs.`
            : `With ${s.judged} settled calls, the true share is likely ${percent(low)} to ${percent(high)}. Guessing gives 50%.`;
    return h('div', {}, el, h('div', { slot: 'analyst-note', text: note }));
}

/** Each maker, or strategy, on its own line, once there is more than one to compare. */
function compared(calls: readonly Call[], of: (c: Call) => string): HTMLElement[] {
    const names = [...new Set(calls.map(of))];
    if (names.length < 2) return [];
    return [
        h(
            'div',
            { slot: 'analyst-makers' },
            ...names.flatMap((name) => {
                const s = stats(calls.filter((c) => of(c) === name));
                return [h('span', { text: name }), h('span', { text: s.judged ? `${s.right} of ${s.judged} right` : `${s.calls} open` }), h('span', { text: s.trades ? signed(s.r) : '' })];
            }),
        ),
    ];
}

function rules(): HTMLElement {
    return h(
        'details',
        { slot: 'analyst-note' },
        h('summary', { text: 'How calls are scored' }),
        h('p', { text: `A direction is right when price moves ${MOVE_ATR} average candles its way before it moves as far against it, within ${HORIZON} candles of its timeframe. Neutral calls claim nothing and are not counted.` }),
        h('p', { text: 'A trade idea counts from its entry. R is what it made in multiples of its risk: −1R is a full loss. When one candle reaches both the stop and the target, it is a loss. Fees are not included.' }),
    );
}

function row(c: Call, record: TrackRecord): HTMLElement {
    const [text, variant] = BIAS[c.bias];
    const { direction, idea } = c.result ?? {};
    const state = c.bias === 'neutral' ? null : (direction?.state ?? 'open');
    const lines = [
        h(
            'span',
            {},
            createBadge({ text, variant }).el,
            h('b', { text: `${nameOf(c.symbol)} · ${timeframeName(c.timeframe)}` }),
            h('span', { data: { state: state ?? '' }, text: state ? DIRECTION[state] : 'Nothing claimed' }),
        ),
        h('span', { text: [day(c.at), `${percent(c.confidence)} confident`, c.by, ...(c.replay ? ['replay'] : [])].join(' · ') }),
    ];
    if (c.idea) {
        const ratio = Math.abs(c.idea.target - c.idea.entry) / Math.abs(c.idea.entry - c.idea.stop);
        const s = idea?.state ?? 'waiting';
        lines.push(h('span', { text: `${c.strategy ? `${strategyOf(c)}, ${c.idea.direction}` : c.idea.direction === 'long' ? 'Long' : 'Short'}, ${ratio.toFixed(1)} to 1: ${IDEA[s]}${idea && 'r' in idea ? `, ${signed(idea.r)}` : ''}` }));
    }
    return h('button', { attrs: { type: 'button', title: c.summary }, on: { click: () => void record.show(c) } }, ...lines);
}
