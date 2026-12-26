// What one run did to the chart, so that all of it can be taken back and nothing else is.
import type { DrawingOrigin, SerializedDrawing, Vela } from '@luxalgo/vela';

/** The author every drawing of the analyst carries, whoever drives it. */
export const ANALYST = 'agent:vela';

export class RunJournal {
    /** Drawings this run placed. */
    readonly drawings = new Set<string>();
    /** Indicators this run added. */
    readonly indicators = new Set<string>();
    /** Drawings of earlier runs, as they were before this run changed or removed them. */
    private readonly before = new Map<string, SerializedDrawing>();
    private market: { from: { symbol?: string; timeframe?: string }; to: { symbol?: string; timeframe?: string } } | null = null;
    private style: { from: unknown; to: string } | null = null;

    constructor(
        readonly chart: Vela,
        readonly author: string,
        readonly run: string,
    ) {}

    /** How much of the chart is different because of this run. */
    get changes(): number {
        const here = new Set(this.chart.drawings.all().map((d) => d.id));
        const placed = [...this.drawings].filter((id) => here.has(id)).length;
        return placed + this.before.size + this.indicators.size + (this.market ? 1 : 0) + (this.style ? 1 : 0);
    }

    origin(reason: string): DrawingOrigin {
        return { author: this.author, run: this.run, reason };
    }

    /** Edit the drawings as part of this run's one undo step. */
    edit<T>(fn: () => T): T {
        return this.chart.drawings.transaction(fn, { join: `${this.author}/${this.run}` });
    }

    /** The drawing, when it is the analyst's to change; the user's own never are. */
    owned(id: string): SerializedDrawing | 'missing' | 'foreign' {
        const doc = this.chart.drawings.all().find((d) => d.id === id);
        if (!doc) return 'missing';
        return doc.origin?.author === this.author ? doc : 'foreign';
    }

    /** Call before changing a drawing: one of an earlier run is remembered as it was. */
    remember(doc: SerializedDrawing): void {
        if (!this.drawings.has(doc.id) && !this.before.has(doc.id)) this.before.set(doc.id, doc);
    }

    switched(from: { symbol?: string; timeframe?: string }, to: { symbol?: string; timeframe?: string }): void {
        this.market = { from: this.market?.from ?? from, to };
    }

    restyled(from: unknown, to: string): void {
        this.style = { from: this.style ? this.style.from : from, to };
    }

    /**
     * Take back everything the run did. What the user changed since stays: a market or a style
     * is only put back while it is still the one the run chose.
     */
    async discard(): Promise<void> {
        const { chart } = this;
        const here = new Map(chart.drawings.all().map((d) => [d.id, d]));
        // A step of its own, so an undo brings back what was discarded by mistake.
        chart.drawings.transaction(() => {
            const mine = [...this.drawings].filter((id) => here.has(id));
            if (mine.length) chart.drawings.removeMany(mine);
            for (const [id, doc] of this.before) {
                const { anchors, style, text, props, locked, visible, zIndex, showOn, origin } = doc;
                const look = { anchors, style, text, props, zIndex, origin };
                const at = here.has(id) ? id : chart.drawings.add(doc.type, { ...look, paneId: doc.paneId, remember: false })?.id;
                if (at) chart.drawings.update(at, { ...look, locked, visible, showOn }, { remember: false });
            }
        });
        for (const handle of chart.indicators()) if (this.indicators.has(handle.id)) handle.remove();
        if (this.style && chart.renderer.get('priceStyle') === this.style.to) chart.renderer.set('priceStyle', this.style.from);
        const { market } = this;
        const now = chart.market;
        if (market && now.symbol === market.to.symbol && now.timeframe === market.to.timeframe) await chart.setMarket(market.from);
        this.drawings.clear();
        this.indicators.clear();
        this.before.clear();
        this.market = null;
        this.style = null;
    }
}
