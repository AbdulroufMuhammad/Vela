// The AI analyst's page: one chart on live data, and the least interface a run needs. The analyst
// itself is packages/vela-agent; this page only starts it and prints its events.
import { VelaWorkspace } from "../src/workspace";
import { BinanceProvider } from "../src/data/providers/binance";
import { analyze, ChartControl, deepseek, type AnalysisRun, type Conclusion, type RunEvent } from "../packages/vela-agent/src";
import { demoAnalyst } from "./demo-analyst";

const ws = new VelaWorkspace("#workspace", {
  layout: "1",
  symbol: "BTCUSDT",
  timeframe: "60",
  providers: { binance: () => new BinanceProvider() },
  live: true,
  theme: "dark",
});

const $ = <T extends HTMLElement>(id: string): T => document.getElementById(id) as T;
const model = $<HTMLSelectElement>("model");
const key = $<HTMLInputElement>("key");
const task = $<HTMLTextAreaElement>("task");
const log = $("log");
const buttons = { run: $<HTMLButtonElement>("run"), stop: $<HTMLButtonElement>("stop"), keep: $<HTMLButtonElement>("keep"), discard: $<HTMLButtonElement>("discard") };

key.value = sessionStorage.getItem("vela-agent-key") ?? "";
key.addEventListener("change", () => sessionStorage.setItem("vela-agent-key", key.value.trim()));
const showKey = (): void => void ($("key-row").hidden = model.value === "demo");
model.addEventListener("change", showKey);
showKey();

let run: AnalysisRun | null = null;

function print(text: string, kind = ""): HTMLElement {
  const line = document.createElement("div");
  line.className = kind;
  line.textContent = text;
  log.append(line);
  log.scrollTop = log.scrollHeight;
  return line;
}

let open: HTMLElement | null = null;
function show(event: RunEvent): void {
  if (event.type === "text") {
    open ??= print("");
    open.textContent += event.text;
    return;
  }
  if (event.type !== "usage" && event.type !== "reasoning") open = null;
  if (event.type === "call") print(`${event.name} ${event.args.length > 160 ? `${event.args.slice(0, 160)}…` : event.args}`, "call");
  else if (event.type === "result" && !event.ok) print(event.text, "call bad");
}

function refresh(decided = false): void {
  const running = run?.status === "running";
  buttons.run.disabled = running;
  buttons.stop.disabled = !running;
  buttons.keep.disabled = buttons.discard.disabled = !run || running || decided;
}

const summary = (c: Conclusion): string => `${c.bias}, confidence ${c.confidence}\n${c.summary}\nWrong if: ${c.invalidation}`;

function begin(what: string | undefined): AnalysisRun {
  const chart = ws.cell("c1")?.chart;
  if (!chart) throw new Error("The chart is not ready.");
  const adapter = model.value === "demo" ? demoAnalyst() : deepseek({ apiKey: key.value.trim() || undefined });
  const started = analyze({ chart, model: adapter, task: what, onEvent: show });
  run = started;
  log.textContent = "";
  open = null;
  refresh();
  void started.done.then((r) => {
    const tokens = `${r.usage.input} tokens in (${r.usage.cached} cached), ${r.usage.output} out`;
    print(`${r.conclusion ? summary(r.conclusion) : `${r.status}: ${r.note}`}\n${tokens}`, "end");
    refresh();
  });
  return started;
}

buttons.run.addEventListener("click", () => void begin(task.value));
buttons.stop.addEventListener("click", () => run?.stop());
buttons.keep.addEventListener("click", () => {
  run?.keep();
  refresh(true);
});
buttons.discard.addEventListener("click", () => {
  void run?.discard();
  refresh(true);
});

// Claude Code drives this page through the server's /mcp address (scripts/vela-mcp.mjs), over the
// connection hot reload already keeps open.
const control = new ChartControl({
  chart: () => ws.cell("c1")?.chart ?? null,
  analyze: begin,
  analysis: () => run,
  onEvent: (event) => {
    show(event);
    if (event.type === "result" && event.ok && event.name === "finish") print(`Claude Code: ${summary(JSON.parse(event.text) as Conclusion)}`, "end");
  },
});
import.meta.hot?.on("vela:call", ({ id, name, args }: { id: number; name: string; args: string }) => {
  $("bridge").hidden = false;
  $("bridge").textContent = "Claude Code is connected.";
  void control.call(name, args).then((out) => import.meta.hot?.send("vela:result", { id, out }));
});
import.meta.hot?.send("vela:hello");
import.meta.hot?.on("vite:ws:connect", () => import.meta.hot?.send("vela:hello"));

Object.assign(window, { __ws: ws, __run: () => run });
