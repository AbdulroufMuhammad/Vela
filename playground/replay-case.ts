// One case of the replay test, in a frame of replay.html: a chart that ends at a past moment, the
// analyst at work on it, and its conclusion handed to the page around.
import { VelaWorkspace } from "../src/workspace";
import { BinanceProvider } from "../src/data/providers/binance";
import { ChartControl, TrackRecord, type Call } from "../packages/vela-agent/src";
import { sealed } from "../packages/vela-agent/src/replay";
import { claudeBackend } from "./claude-backend";

const HOUR = 3_600_000;
const MOST_MS = 8 * 60_000;
const MESSAGE = "Find the best strategy for this market now and give me the setup";

const hot = import.meta.hot!;
const asked = new URLSearchParams(location.search);
const [id, ticker, timeframe, model] = ["id", "ticker", "timeframe", "model"].map((k) => asked.get(k)!) as [string, string, string, string];
const until = Number(asked.get("until"));

const tell = (message: object) => parent.postMessage({ replay: id, ...message }, location.origin);

const ws = new VelaWorkspace("#workspace", {
  layout: "1",
  symbol: ticker,
  timeframe,
  bars: 20_000,
  history: { mode: "paged", pageBars: 2_000 },
  providers: { binance: () => sealed(new BinanceProvider(), until) },
  live: false,
  theme: "dark",
});
const chart = () => ws.cell("c1")?.chart ?? null;
Object.assign(window, { __ws: ws });

// Empty for every case: one case must not learn from another how the days between them went.
let said: Call | null = null;
const record = new TrackRecord({ chart, store: { load: () => Promise.resolve([]), save: (call) => void (said = call) } });
const control = new ChartControl({ chart, record: { keeper: record, by: () => model } });
hot.on("vela:call", ({ id: call, name, args }: { id: number; name: string; args: string }) => {
  void control.call(name, args).then((out) => hot.send("vela:result", { id: call, out }));
});

async function begin(): Promise<void> {
  const c = chart()!;
  await c.ready();
  await c.replay.start({ from: until - HOUR * (Number(timeframe) / 60) });
  const last = c.bars({ limit: 1 })[0];
  if (!c.replay.state.active || !last || last.time + HOUR * (Number(timeframe) / 60) !== until) throw new Error("The chart does not end where the case does.");
  tell({ state: "working" });
  control.begin();
  const began = Date.now();
  let steps = 0;
  const run = claudeBackend(hot, id).ask({ text: MESSAGE, model }, (event) => {
    if (event.type === "call") tell({ state: "working", steps: (steps += 1) });
    if (event.type !== "end") return;
    clearTimeout(timer);
    const seconds = Math.round((Date.now() - began) / 1000);
    tell(said ? { state: "done", said, steps, seconds } : { state: "failed", steps, seconds, note: event.note ?? (event.ok ? "It gave no conclusion." : "It was stopped.") });
  });
  const timer = setTimeout(() => run.stop(), MOST_MS);
}

begin().catch((err: unknown) => tell({ state: "failed", steps: 0, note: err instanceof Error ? err.message : String(err) }));
