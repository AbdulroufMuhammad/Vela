// The AI analyst's page: a chart on live data with the analyst's chat beside it. Claude answers,
// through the Claude Code installed on this computer (scripts/claude-analyst.mjs starts it). The
// analyst's tools run here, on the chart, and are called over the connection hot reload keeps open.
import { VelaWorkspace } from "../src/workspace";
import { registerSidePanel, registerWidgetAttachment } from "../src/plugin";
import { BinanceProvider } from "../src/data/providers/binance";
import { TwelveDataProvider } from "../src/data/providers/twelvedata";
import { ChartControl } from "../packages/vela-agent/src";
import { analystPanel, type AnalystBackend, type AnswerEvent } from "../packages/vela-agent/src/panel";

const hot = import.meta.hot!;
const MODEL_KEY = "vela-analyst-model";
const MODELS = [
  { id: "opus", name: "Claude Opus", provider: "claude", hint: "Best analysis" },
  { id: "sonnet", name: "Claude Sonnet", provider: "claude", hint: "Faster" },
  { id: "haiku", name: "Claude Haiku", provider: "claude", hint: "Quick questions" },
];

let asked = 0;
const waiting = new Map<string, (event: AnswerEvent) => void>();
hot.on("claude:event", ({ id, event }: { id: string; event: AnswerEvent }) => {
  const hear = waiting.get(id);
  if (event.type === "end") waiting.delete(id);
  hear?.(event);
});
// The server that ran the answers is gone, and they with it.
hot.on("vite:ws:disconnect", () => {
  for (const hear of waiting.values()) hear({ type: "end", ok: false, note: "The connection to the playground server was lost. Start `npm run playground` again." });
  waiting.clear();
});

const claude: AnalystBackend = {
  ask(request, onEvent) {
    const id = String((asked += 1));
    waiting.set(id, onEvent);
    hot.send("claude:ask", { id, ...request });
    return { stop: () => hot.send("claude:stop") };
  },
};

const chart = () => ws.cell("c1")?.chart ?? null;
const chat = new ChartControl({ chart });
const panel = analystPanel({
  backend: claude,
  models: MODELS,
  model: MODELS.find((m) => m.id === localStorage.getItem(MODEL_KEY))?.id ?? "opus",
  onModel: (id) => localStorage.setItem(MODEL_KEY, id),
  begin: () => chat.begin(),
});
registerSidePanel(panel.descriptor);
registerWidgetAttachment({
  id: "analyst-open",
  mount(ctx) {
    // On a phone the panel covers the chart, so there it waits for its button.
    if (matchMedia("(min-width: 900px)").matches) setTimeout(() => ctx.togglePanel("analyst", true));
    return () => {};
  },
});

// Stocks, ETFs, currencies and metals, once their key is set (scripts/twelve-data.mjs holds it).
const twelve = await fetch("/twelvedata/status")
  .then((r) => r.json() as Promise<{ ready: boolean; why?: string; creditsPerMinute?: number }>)
  .catch(() => ({ ready: false, why: "The playground server did not answer.", creditsPerMinute: undefined }));
if (!twelve.ready) console.info(`Stocks, forex and gold are off. ${twelve.why}`);

const ws = new VelaWorkspace("#workspace", {
  layout: "1",
  symbol: "BTCUSDT",
  timeframe: "60",
  // A page of history is one credit of a small budget, so more of it loads only when scrolled to.
  bars: 20_000,
  history: { mode: "paged", pageBars: 5_000 },
  providers: {
    binance: () => new BinanceProvider(),
    ...(twelve.ready ? { twelvedata: () => new TwelveDataProvider({ baseUrl: "/twelvedata", creditsPerMinute: twelve.creditsPerMinute }) } : {}),
  },
  live: true,
  theme: "dark",
});

// A Claude Code in a terminal works on the same chart, in its own name and never at the same time.
const guest = new ChartControl({
  chart,
  busy: () => (panel.working ? "The analyst in the chart's chat is at work. Wait until it is done." : null),
  onEvent: (e) => panel.outside(e.type === "call" ? { ...e, args: JSON.parse(e.args) as unknown } : e),
});
hot.on("vela:call", ({ id, name, args, own }: { id: number; name: string; args: string; own: boolean }) => {
  void (own ? chat : guest).call(name, args).then((out) => hot.send("vela:result", { id, out }));
});
hot.send("vela:hello");
hot.on("vite:ws:connect", () => hot.send("vela:hello"));

Object.assign(window, { __ws: ws });
