import type { Strategy } from './backtest';

/** One way of making money for each thing a market does. Each comes for both sides. */
const KINDS: ReadonlyArray<{ name: string; idea: string; rules(up: boolean): Omit<Strategy, 'name' | 'direction'> }> = [
    {
        name: 'trend pullback',
        idea: 'A trend dips to its average and turns back.',
        rules: (up) => ({
            when: up ? ['ema(20) > ema(50)', 'ema(50) > ema(50)[10]', 'low <= ema(20)', 'close > ema(20)', 'close > open'] : ['ema(20) < ema(50)', 'ema(50) < ema(50)[10]', 'high >= ema(20)', 'close < ema(20)', 'close < open'],
            stop: up ? 'lowest(5) - 0.5 * atr(14)' : 'highest(5) + 0.5 * atr(14)',
            target_r: 2,
        }),
    },
    {
        name: 'breakout',
        idea: 'Price closes beyond everything of the last 20 candles and keeps going.',
        rules: (up) => ({ when: [up ? 'close > highest(20)[1]' : 'close < lowest(20)[1]'], stop: up ? 'close - 2 * atr(14)' : 'close + 2 * atr(14)', target_r: 2 }),
    },
    {
        name: 'squeeze breakout',
        idea: 'The market goes quiet, then leaves its range.',
        rules: (up) => ({ when: ['atr_rank(100)[1] < 25', up ? 'close > highest(20)[1]' : 'close < lowest(20)[1]'], stop: up ? 'lowest(10)' : 'highest(10)', target_r: 2 }),
    },
    {
        name: 'breakout retest',
        idea: 'After a breakout, price comes back to the broken level and holds it.',
        rules: (up) =>
            up
                ? { when: ['close > highest(20)[1]'], entry: 'highest(20)[1]', stop: 'highest(20)[1] - 1.5 * atr(14)', target_r: 2 }
                : { when: ['close < lowest(20)[1]'], entry: 'lowest(20)[1]', stop: 'lowest(20)[1] + 1.5 * atr(14)', target_r: 2 },
    },
    {
        name: 'range edge',
        idea: 'Without a trend, the edge of the range holds and price returns to the middle.',
        rules: (up) => ({
            when: up ? ['adx(14) < 20', 'low <= lowest(50)[1] + 0.5 * atr(14)', 'close > lowest(50)[1]', 'close > open'] : ['adx(14) < 20', 'high >= highest(50)[1] - 0.5 * atr(14)', 'close < highest(50)[1]', 'close < open'],
            stop: up ? 'lowest(50) - 0.5 * atr(14)' : 'highest(50) + 0.5 * atr(14)',
            target: '(highest(50) + lowest(50)) / 2',
        }),
    },
    {
        name: 'sweep reversal',
        idea: 'Price takes the stops beyond an old extreme and closes back inside.',
        rules: (up) =>
            up
                ? { when: ['low < lowest(20)[1]', 'close > lowest(20)[1]'], stop: 'low - 0.25 * atr(14)', target_r: 2 }
                : { when: ['high > highest(20)[1]', 'close < highest(20)[1]'], stop: 'high + 0.25 * atr(14)', target_r: 2 },
    },
    {
        name: 'stretched return',
        idea: 'Price has run too far from its average and snaps back to it.',
        rules: (up) => ({ when: up ? ['close < sma(20) - 2 * stdev(20)', 'rsi(14) < 30'] : ['close > sma(20) + 2 * stdev(20)', 'rsi(14) > 70'], stop: up ? 'close - 1.5 * atr(14)' : 'close + 1.5 * atr(14)', target: 'sma(20)' }),
    },
    {
        name: 'momentum candle',
        idea: 'One candle much bigger than usual starts a move.',
        rules: (up) => ({ when: [up ? 'close - open > 1.5 * atr(14)[1]' : 'open - close > 1.5 * atr(14)[1]'], stop: up ? '(open + close) / 2 - 0.5 * atr(14)' : '(open + close) / 2 + 0.5 * atr(14)', target_r: 1.5 }),
    },
];

export const PRESETS: ReadonlyArray<Strategy & { idea: string }> = KINDS.flatMap(({ name, idea, rules }) => (['long', 'short'] as const).map((direction) => ({ name, direction, idea, ...rules(direction === 'long') })));
