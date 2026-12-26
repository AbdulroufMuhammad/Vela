import type { Vela } from '@luxalgo/vela';

/** What entering and leaving usually costs together, as a share of the price: fees and the spread. */
const COSTS: Readonly<Record<string, number>> = { crypto: 0.001, forex: 0.0002, stock: 0.0004, etf: 0.0003, commodity: 0.0003 };

export const costOf = (chart: Vela): number => COSTS[typeOf(chart)] ?? 0.0005;

function typeOf(chart: Vela): string {
    const found = chart.data.resolve(chart.market.symbol ?? '');
    return (found && chart.data.symbols(found.provider).find((s) => s.ticker === found.ticker)?.type) || 'crypto';
}
