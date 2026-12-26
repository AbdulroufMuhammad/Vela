/** Wall-clock + sleep, injected so the gate is unit-testable without real timers. */
export interface CreditGateClock {
    now(): number;
    delay(ms: number): Promise<void>;
}

const REAL_CLOCK: CreditGateClock = {
    now: () => Date.now(),
    delay: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
};

const MINUTE_MS = 60_000;

/**
 * Keeps requests inside a plan that allows so many credits per minute. The source counts by
 * the clock's minute, which this end cannot see exactly, so the gate allows the credits in any
 * 60 seconds: whatever minute the source counts, it never holds more.
 */
export class CreditGate {
    /** When each credit of the last minute was spent, oldest first. */
    private spent: number[] = [];
    private pausedUntil = 0;
    /** The line: each request waits for the one before it to get its credit. */
    private last: Promise<void> = Promise.resolve();

    constructor(
        private readonly perMinute: number,
        private readonly clock: CreditGateClock = REAL_CLOCK,
    ) {}

    /** Credits that can be spent right now. */
    free(): number {
        if (this.clock.now() < this.pausedUntil) return 0;
        this.forget();
        return Math.max(0, this.perMinute - this.spent.length);
    }

    /** Resolves once a credit is there, and takes it. First come, first served. */
    spend(): Promise<void> {
        this.last = this.last.then(async () => {
            while (this.free() === 0) {
                const next = this.spent.length >= this.perMinute ? this.spent[0]! + MINUTE_MS : 0;
                await this.clock.delay(Math.max(this.pausedUntil, next) - this.clock.now());
            }
            this.spent.push(this.clock.now());
        });
        return this.last;
    }

    /** The source says the credits are used up (another tab or program spent them): wait `ms`. */
    pauseFor(ms: number): void {
        this.pausedUntil = Math.max(this.pausedUntil, this.clock.now() + ms);
    }

    private forget(): void {
        const from = this.clock.now() - MINUTE_MS;
        while (this.spent.length > 0 && this.spent[0]! <= from) this.spent.shift();
    }
}
