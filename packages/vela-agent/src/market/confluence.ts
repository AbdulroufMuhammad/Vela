export interface Evidence {
    name: string;
    price: number;
    /** 1 for a plain reason, more for a strong one. */
    weight: number;
}

export interface ConfluenceZone {
    low: number;
    high: number;
    score: number;
    reasons: string[];
}

/** Prices that several independent reasons agree on, strongest first. One reason alone is no zone. */
export function confluence(evidence: readonly Evidence[], width: number): ConfluenceZone[] {
    const left = [...evidence].sort((a, b) => a.price - b.price);
    const out: ConfluenceZone[] = [];
    while (left.length) {
        // The heaviest window first, so a strong zone is not split between two weak ones.
        let best: Evidence[] = [];
        let weight = 0;
        for (let i = 0; i < left.length; i += 1) {
            const group = left.filter((e, j) => j >= i && e.price - left[i]!.price <= width);
            const w = group.reduce((a, e) => a + e.weight, 0);
            if (w > weight) [best, weight] = [group, w];
        }
        for (const e of best) left.splice(left.indexOf(e), 1);
        if (new Set(best.map((e) => e.name)).size >= 2) {
            out.push({ low: best[0]!.price, high: best[best.length - 1]!.price, score: weight, reasons: best.map((e) => e.name) });
        }
    }
    return out.sort((a, b) => b.score - a.score);
}
