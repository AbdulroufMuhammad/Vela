// When the markets trade. The holidays, early closes and daylight saving time of the US stock
// exchanges are worked out from their standing rules. An unscheduled closing (a day of mourning,
// a storm) follows no rule and is not known here.

const DAY_MS = 86_400_000;
const MINUTE_MS = 60_000;

/** Regular and extended hours, in minutes of the New York day. */
const OPEN = 9.5 * 60;
const CLOSE = 16 * 60;
const EARLY_CLOSE = 13 * 60;
const EXTENDED_OPEN = 4 * 60;
const EXTENDED_CLOSE = 20 * 60;
const EARLY_EXTENDED_CLOSE = 17 * 60;

/** Currencies and metals trade around the clock from Sunday to Friday at this New York time. */
const WEEK_TURNS = 17 * 60;

/** Days are held as the epoch ms of their UTC midnight. */
const day = (year: number, month: number, date: number): number => Date.UTC(year, month - 1, date);
const weekday = (d: number): number => new Date(d).getUTCDay();

/** The nth given weekday (0 = Sunday) of a month. */
function nth(year: number, month: number, wanted: number, n: number): number {
    const first = day(year, month, 1);
    return first + (((wanted - weekday(first) + 7) % 7) + (n - 1) * 7) * DAY_MS;
}

function easter(year: number): number {
    const a = year % 19;
    const b = Math.floor(year / 100);
    const c = year % 100;
    const d = (19 * a + b - Math.floor(b / 4) - Math.floor((b - Math.floor((b + 8) / 25) + 1) / 3) + 15) % 30;
    const e = (32 + 2 * (b % 4) + 2 * Math.floor(c / 4) - d - (c % 4)) % 7;
    const f = d + e - 7 * Math.floor((a + 11 * d + 22 * e) / 451) + 114;
    return day(year, Math.floor(f / 31), (f % 31) + 1);
}

/** The day a fixed-date holiday is kept: Friday for a Saturday, Monday for a Sunday. */
function observed(d: number): number {
    return weekday(d) === 6 ? d - DAY_MS : weekday(d) === 0 ? d + DAY_MS : d;
}

function holidays(year: number): Set<number> {
    const newYear = day(year, 1, 1);
    const lastOfMay = day(year, 5, 31);
    return new Set([
        // Never moved to the Friday before: that is the last trading day of the year.
        ...(weekday(newYear) === 6 ? [] : [observed(newYear)]),
        nth(year, 1, 1, 3), // Martin Luther King Jr. Day
        nth(year, 2, 1, 3), // Washington's Birthday
        easter(year) - 2 * DAY_MS, // Good Friday
        lastOfMay - ((weekday(lastOfMay) + 6) % 7) * DAY_MS, // Memorial Day
        ...(year >= 2022 ? [observed(day(year, 6, 19))] : []), // Juneteenth
        observed(day(year, 7, 4)),
        nth(year, 9, 1, 1), // Labor Day
        nth(year, 11, 4, 4), // Thanksgiving
        observed(day(year, 12, 25)),
    ]);
}

/** The day before Independence Day, the day after Thanksgiving and Christmas Eve, when they trade. */
function closesEarly(d: number, year: number): boolean {
    return d === day(year, 7, 3) || d === nth(year, 11, 4, 4) + DAY_MS || d === day(year, 12, 24);
}

/** New York's distance behind UTC at any trading hour of a day (clocks change at 02:00, on a Sunday). */
function behindUtc(d: number, year: number): number {
    return (d >= nth(year, 3, 0, 2) && d < nth(year, 11, 0, 1) ? 4 : 5) * 60;
}

/** The `[open, close)` windows between two times, epoch ms, ascending. */
export function usMarketHours(from: number, to: number, extended = false): Array<readonly [number, number]> {
    const out: Array<readonly [number, number]> = [];
    let closedIn = 0;
    let closed = new Set<number>();
    // A New York trading day lies within the UTC day of its date, up to its extended close, which
    // can fall on the next one.
    for (let d = Math.floor(from / DAY_MS) * DAY_MS - DAY_MS; d < to; d += DAY_MS) {
        if (weekday(d) === 0 || weekday(d) === 6) continue;
        const year = new Date(d).getUTCFullYear();
        if (closedIn !== year) closed = holidays((closedIn = year));
        if (closed.has(d)) continue;
        const early = closesEarly(d, year);
        const midnight = d + behindUtc(d, year) * MINUTE_MS;
        const start = midnight + (extended ? EXTENDED_OPEN : OPEN) * MINUTE_MS;
        const end = midnight + (extended ? (early ? EARLY_EXTENDED_CLOSE : EXTENDED_CLOSE) : early ? EARLY_CLOSE : CLOSE) * MINUTE_MS;
        if (end > from && start < to) out.push([start, end]);
    }
    return out;
}

/** Whether a stretch of time lies wholly in the weekend of the currency and metal markets. */
export function inSpotWeekend(from: number, to: number): boolean {
    const d = Math.floor(from / DAY_MS) * DAY_MS;
    const friday = d - ((weekday(d) + 2) % 7) * DAY_MS;
    const turns = (at: number): number => at + (behindUtc(at, new Date(at).getUTCFullYear()) + WEEK_TURNS) * MINUTE_MS;
    return from >= turns(friday) && to <= turns(friday + 2 * DAY_MS);
}
