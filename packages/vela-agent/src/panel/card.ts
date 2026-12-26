import { createBadge } from '@luxalgo/vela-ui/badge';
import { h } from '@luxalgo/vela-ui/h';
import type { Conclusion } from '../tools';

const price = (v: number): string => v.toLocaleString('en-US', { maximumFractionDigits: Math.abs(v) >= 1000 ? 2 : 8 });
const BADGE = { bullish: ['Bullish', 'up'], bearish: ['Bearish', 'down'], neutral: ['Neutral', 'secondary'] } as const;

const section = (title: string, ...lines: string[]): HTMLElement => h('div', {}, h('h4', { text: title }), ...lines.map((text) => h('div', { text })));

/** The conclusion as something to read at a glance and to hold the analyst to later. */
export function conclusionCard(c: Conclusion, market: string): HTMLElement {
    const [text, variant] = BADGE[c.bias];
    const percent = Math.round(c.confidence * 100);
    const el = h('section', { slot: 'analyst-card', data: { bias: c.bias } });
    el.append(
        h('header', {}, createBadge({ text, variant }).el, h('span', { text: `${percent}% confident` }), h('span', { text: market })),
        h('div', { slot: 'analyst-meter', attrs: { 'aria-hidden': 'true' } }, h('i', { style: `width:${percent}%` })),
        h('p', { text: c.summary }),
    );
    if (c.strategy) el.append(section(`Strategy: ${c.strategy.name}`, c.strategy.evidence));
    if (c.idea) {
        const { direction, entry, stop, target, reason, after_close: first } = c.idea;
        const ratio = Math.abs(target - entry) / Math.abs(entry - stop);
        const cell = (name: string, value: string, more = ''): HTMLElement => h('div', {}, h('dt', { text: name }), h('dd', { text: value }), ...(more ? [h('dd', { data: { more: '' }, text: more })] : []));
        const away = (v: number): string => `${((100 * Math.abs(v - entry)) / entry).toFixed(1)}% away`;
        el.append(
            h(
                'div',
                {},
                h('h4', { text: `Trade idea: ${direction}, ${ratio.toFixed(1)} to 1` }),
                ...(first ? [h('div', { text: `Only after a candle closes ${first.side} ${price(first.price)}` })] : []),
                h('dl', { slot: 'analyst-idea' }, cell('Entry', price(entry)), cell('Stop', price(stop), away(stop)), cell('Target', price(target), away(target))),
                h('div', { slot: 'analyst-note', text: reason }),
            ),
        );
    }
    if (c.other_path) el.append(section('If it goes the other way', c.other_path.when, c.other_path.then));
    if (c.levels.length) {
        const list = h('dl', { slot: 'analyst-levels' });
        for (const l of [...c.levels].sort((a, b) => b.price - a.price)) {
            list.append(h('dt', { data: { role: l.role }, text: price(l.price) }), h('dd', { text: l.note || l.role }));
        }
        el.append(h('div', {}, h('h4', { text: 'Prices to watch' }), list));
    }
    el.append(section('Wrong if', c.invalidation));
    return el;
}
