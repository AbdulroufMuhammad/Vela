// A stand-in for a model on the analyst page: fixed rules over the same tools, so the page shows a
// whole run with no provider, no key and no cost. It reads every price from the tools, as a model must.
import { scriptedModel, type ModelAdapter, type ScriptedTurn } from "../packages/vela-agent/src";

interface Swing { kind: "high" | "low"; time: string; price: number }
interface Level { price: number; role: "support" | "resistance"; touches: number; first_touch: string; distance_in_atr: number }

export function demoAnalyst(): ModelAdapter {
  return scriptedModel(async (messages, turn): Promise<ScriptedTurn> => {
    await new Promise((r) => setTimeout(r, 350)); // so that the drawings are seen to arrive
    const read = <T>(name: string): T => {
      const found = [...messages].reverse().find((m) => m.role === "tool" && m.name === name);
      return JSON.parse(found?.role === "tool" ? found.text : "{}") as T;
    };
    if (turn === 0) return { text: "Measuring the market.", calls: [{ name: "get_market" }, { name: "measure_market" }] };
    if (turn === 1) return { calls: [{ name: "find_swings", args: { strength: 5 } }, { name: "find_levels" }] };

    const market = read<{ last_price: number; last_bar_opened: string }>("get_market");
    const state = read<{ regime: string; atr: number }>("measure_market");
    const swings = read<{ swings: Swing[] }>("find_swings").swings;
    const { levels } = read<{ levels: Level[] }>("find_levels");
    const below = levels.find((l) => l.role === "support");
    const above = levels.find((l) => l.role === "resistance");
    const up = state.regime === "trend_up";
    const trending = up || state.regime === "trend_down";
    const point = ({ time, price }: Swing) => ({ time, price });

    if (turn === 2) {
      const drawings: object[] = [above, below].flatMap((l) =>
        l ? [{ type: "hline", points: [{ price: l.price }], label: `${l.role === "support" ? "Support" : "Resistance"}, ${l.touches} touches`, color: l.role === "support" ? "#26a69a" : "#ef5350", reason: `${l.touches} swings turned here` }] : [],
      );
      if (trending) {
        const side = swings.filter((s) => s.kind === (up ? "low" : "high")).slice(-2);
        if (side.length === 2) drawings.push({ type: "trendline", points: side.map(point), extend: "right", color: "#f5a623", width: 2, reason: `The last two swing ${up ? "lows" : "highs"} of the trend` });
        const [a, b] = swings.slice(-2);
        if (a && b) drawings.push({ type: "fibretracement", points: [point(a), point(b)], reason: "The last leg, for the depth of a pullback" });
      } else if (above && below) {
        const from = [above.first_touch, below.first_touch].sort()[0]!;
        drawings.push({ type: "box", points: [{ time: from, price: above.price }, { time: market.last_bar_opened, price: below.price }], fill: "#5b9cf622", settings: { "box.midline": true }, reason: "The range between the nearest levels" });
      }
      return { text: `The market measures as ${state.regime.replace("_", " ")}.`, calls: [{ name: "add_indicator", args: { type: "rsi" } }, ...(drawings.length ? [{ name: "draw", args: { drawings } }] : [])] };
    }
    const bias = up ? "bullish" : trending ? "bearish" : "neutral";
    return {
      calls: [
        {
          name: "finish",
          args: {
            bias,
            confidence: trending ? 0.6 : 0.5,
            summary: `Simulated analyst. The market measures as ${state.regime.replace("_", " ")}; the nearest levels and the structure are drawn.`,
            invalidation: trending ? `A close beyond ${(up ? below : above)?.price ?? "the last swing"}` : "A close outside the marked levels",
            levels: [above, below].flatMap((l) => (l ? [{ price: l.price, role: l.role }] : [])),
          },
        },
      ],
    };
  }, "simulated analyst");
}
