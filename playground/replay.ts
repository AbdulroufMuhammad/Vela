// The replay test: Claude analyzes forty past charts it cannot see past the end of, three at a time,
// and each call is scored beside simple rules. Results stay on this computer (scripts/replay-test.mjs).
import { BinanceProvider } from "../src/data/providers/binance";
import { timeframeToMs } from "../src/data/timeframe";
import { createButton } from "../packages/vela-ui/src/components/button";
import { ensureUIHost } from "../src/ui";
import { DARK_THEME } from "../src/core/theme";
import type { Call } from "../packages/vela-agent/src";
import { CONTENDERS, judgeCase, scoredSpan, standings, type Contender, type Outcome, type ReplayCase } from "../packages/vela-agent/src/replay";
import { CASES } from "./replay-plan";

const AT_ONCE = 3;
const MODEL = "opus";
/** Entering and leaving a crypto trade: fees and the spread. */
const COST = 0.001;
const FINE = "5";

interface Row {
  id: string;
  begun?: number;
  said?: Call;
  failed?: string;
  seconds?: number;
}

const hot = import.meta.hot!;
const $ = <T extends HTMLElement>(id: string): T => document.getElementById(id) as T;
ensureUIHost($("app"), DARK_THEME);

const market = new BinanceProvider();
const outcomes = new Map<string, Outcome>();
const rows = new Map<string, Row>();
const working = new Map<string, { frame: HTMLElement; note: HTMLElement }>();
let limit = 0;
let on = false;
let stopped = "";

const day = (ms: number): string => new Date(ms).toLocaleString("en-US", { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", hour12: false, timeZone: "UTC" });
const percent = (v: number): string => `${Math.round(v * 100)}%`;
const signed = (r: number, digits = 2): string => (Number.isFinite(r) ? `${r < 0 ? "−" : "+"}${Math.abs(r).toFixed(digits)}R` : "—");
const el = (tag: string, text = "", tone = ""): HTMLElement => {
  const out = document.createElement(tag);
  out.textContent = text;
  if (tone) out.dataset.tone = tone;
  return out;
};

const go = createButton({ text: "Start", variant: "default", onClick: () => turn(!on) });
document.querySelector("header")!.append(go.el);

function turn(to: boolean): void {
  on = to;
  stopped = "";
  fill();
  draw();
}

const left = (): ReplayCase[] => CASES.filter((c) => !rows.has(c.id) && !working.has(c.id));

function fill(): void {
  while (on && working.size < AT_ONCE && left().length && rows.size + [...working.keys()].filter((id) => !rows.has(id)).length < limit) open(left()[0]!);
  if (!left().length && !working.size) on = false;
}

function open(c: ReplayCase): void {
  const figure = el("figure");
  const box = el("div");
  const frame = document.createElement("iframe");
  frame.src = `./replay-case.html?${new URLSearchParams({ id: c.id, ticker: c.ticker, timeframe: c.timeframe, until: String(c.until), model: MODEL })}`;
  const note = el("figcaption", `${c.ticker}, ${day(c.until)} UTC: loading the chart`);
  box.append(frame);
  figure.append(box, note);
  $("frames").append(figure);
  working.set(c.id, { frame: figure, note });
}

// The charts keep a full page's size, for the analyst's pictures of them, and are only shown small.
new ResizeObserver(() => {
  for (const frame of document.querySelectorAll("iframe")) frame.style.transform = `scale(${frame.parentElement!.clientWidth / 1200})`;
}).observe($("frames"));

addEventListener("message", ({ origin, data }: MessageEvent<{ replay?: string; state: string; steps?: number; seconds?: number; said?: Call; note?: string }>) => {
  const at = data?.replay ? working.get(data.replay) : undefined;
  if (origin !== location.origin || !at) return;
  const c = CASES.find((k) => k.id === data.replay)!;
  if (data.state === "working") {
    at.note.textContent = `${c.ticker}, ${day(c.until)} UTC: ${data.steps ? `${data.steps} steps` : "reading the chart"}`;
    return;
  }
  hot.send("replay:save", { id: c.id, steps: data.steps, seconds: data.seconds, ...(data.said ? { said: data.said } : { failed: data.note ?? "It gave no conclusion." }) });
  at.frame.remove();
  working.delete(c.id);
  if (!data.said && !data.steps) {
    // Nothing was spent and the next would fail the same way: say why instead of going on.
    on = false;
    stopped = data.note ?? "";
  }
  draw();
});

hot.on("replay:all", async ({ cases, limit: most }: { cases: Row[]; limit: number }) => {
  limit = most;
  rows.clear();
  for (const r of cases) rows.set(r.id, r);
  fill();
  draw();
  await Promise.all(CASES.map(judge));
  draw();
});
hot.send("replay:load");
hot.on("vite:ws:connect", () => hot.send("replay:load"));

const judging = new Set<string>();
/** The candles come from the open market here, never from the frame the analyst works in. */
async function judge(c: ReplayCase): Promise<void> {
  const said = rows.get(c.id)?.said;
  if (!said || outcomes.has(c.id) || judging.has(c.id)) return;
  judging.add(c.id);
  try {
    const size = timeframeToMs(FINE);
    const { from, to } = scoredSpan(c, said.timeframe);
    const [before, after] = await Promise.all([
      market.getBars(c.ticker, c.timeframe, { to: c.until - 1, limit: 300 }),
      market.getBars(c.ticker, FINE, { from, to: Math.min(to, Date.now()), limit: 50_000 }),
    ]);
    const settled = after.filter((b) => b.time >= from && b.time + size <= Date.now());
    if (before.length && settled.length) outcomes.set(c.id, judgeCase(c, said, before, settled, FINE, COST));
  } finally {
    judging.delete(c.id);
  }
}

function draw(): void {
  const list = [...outcomes.values()];
  const failed = [...rows.values()].filter((r) => r.begun && !r.said && !working.has(r.id)).length;
  go.el.textContent = on ? "Pause" : rows.size ? "Go on" : "Start";
  go.el.hidden = !on && !working.size && (!left().length || rows.size >= limit);
  go.el.toggleAttribute("disabled", !on && (!left().length || rows.size >= limit));
  $("state").textContent = [`${list.length} of ${CASES.length} scored`, working.size ? `${working.size} running` : "", failed ? `${failed} without a conclusion` : "", !on && working.size ? "pausing after these" : ""].filter(Boolean).join(", ");
  $("lead").textContent =
    stopped ||
    `Claude analyzes ${CASES.length} hourly charts between ${day(CASES[0]!.until)} and ${day(CASES[CASES.length - 1]!.until)} UTC. Each chart ends at its date: later prices are not on the page, and there is no news. The test stops after ${limit} analyses.`;
  table(list);
  cases();
}

function table(list: Outcome[]): void {
  const s = standings(list);
  const head = ["", "Direction right", "Trades", "Won", "Average per trade", "Total", "Analyst ahead by, per chart"];
  $("standings").replaceChildren(
    line("th", head),
    ...(Object.keys(CONTENDERS) as Contender[]).map((who) => {
      const { judged, right, trades, won, r, lead } = s[who];
      const tone = r >= 0 ? "up" : "down";
      return line("td", [
        CONTENDERS[who],
        judged ? `${percent(right / judged)} (${right} of ${judged})` : "—",
        String(trades),
        trades ? percent(won / trades) : "—",
        [trades ? signed(r / trades) : "—", trades ? tone : ""],
        [trades ? signed(r, 1) : "—", trades ? tone : ""],
        lead && list.length > 1 ? `${signed(lead.mean)} (${signed(lead.low)} to ${signed(lead.high)})` : "—",
      ]);
    }),
  );
  $("verdict").textContent = "R is a result in multiples of what the stop put at risk, after 0.1% costs. The ranges hold 95% of the luck: one that includes 0 does not tell the two apart. The rules enter at once, with a stop of 1.5 and a target of 3 average candles.";
}

function cases(): void {
  $("cases").replaceChildren(
    line("th", ["Chart", "Said", "Confidence", "Direction", "Trade", "Result"]),
    ...CASES.map((c) => {
      const r = rows.get(c.id);
      const o = outcomes.get(c.id)?.calls.analyst;
      const name = `${c.ticker}, ${day(c.until)}`;
      if (!r) return line("td", [name, "", "", "", "", ""]);
      if (!r.said) return line("td", [name, working.has(c.id) ? "working" : (r.failed ?? "interrupted"), "", "", "", ""]);
      const { bias, confidence, idea } = r.said;
      const result = o?.result?.idea;
      return line("td", [
        name,
        bias,
        percent(confidence),
        bias === "neutral" ? "—" : (o?.result?.direction?.state ?? "…"),
        idea ? `${idea.direction}, ${(Math.abs(idea.target - idea.entry) / Math.abs(idea.entry - idea.stop)).toFixed(1)} to 1` : "none",
        result && "r" in result ? [`${result.state} ${signed(result.r)}`, result.r >= 0 ? "up" : "down"] : (result?.state ?? "—"),
      ]);
    }),
  );
}

function line(tag: "th" | "td", cells: ReadonlyArray<string | [string, string]>): HTMLElement {
  const tr = el("tr");
  tr.append(...cells.map((c) => (typeof c === "string" ? el(tag, c) : el(tag, ...c))));
  return tr;
}

Object.assign(window, { __replay: { outcomes, rows, working, start: () => turn(true), pause: () => turn(false) } });
