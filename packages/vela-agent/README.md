# vela-agent

An AI analyst for a Vela chart. A model reads the market through tools, draws its analysis on the
chart, and ends with a conclusion you can check later. It places no orders.

The package is private to this repository and runs from source. It uses only Vela's public API;
`npm run lint` enforces that.

## Try it

```sh
npm run playground   # then open http://localhost:5190/agent.html
```

The simulated analyst needs no key. For DeepSeek flash, choose it and enter an API key: the page
keeps it in the tab's session storage and sends it to the provider only.

## Drive it from Claude Code

The playground serves an MCP address, `http://localhost:5190/mcp`, and `.mcp.json` at the repository
root points Claude Code to it.

1. Run `npm run playground` and open `http://localhost:5190/agent.html`.
2. Start `claude` in the repository and approve the `vela` server when asked. If Claude Code was
   already running, reconnect with `/mcp`.
3. Ask for what you want: "analyze this chart", "switch to 4 hours and mark the range", "have the
   analyst look at it, then fix its trend line".

Claude Code gets every analyst tool, plus `screenshot`, `start_analysis`, `check_analysis`,
`stop_analysis`, `keep_changes` and `discard_changes`. With several pages open, it works on the one
opened last. The address accepts programs on this computer only, never web pages.

To offer the same control elsewhere, wire `ChartControl` to your own transport.

## Use it

```ts
import { analyze, deepseek } from '@luxalgo/vela-agent';

const run = analyze({
    chart,
    model: deepseek({ apiKey }),
    task: 'Where is the trend likely to pause?',
    onEvent: (event) => console.log(event),
});

await run.done; // never rejects
if (run.status === 'completed') console.log(run.conclusion);
await run.discard(); // or run.keep()
```

- `deepseek()` connects DeepSeek flash, the model in use. `openAICompatible()` connects any other
  provider that speaks the chat-completions protocol. Leave `apiKey` out when a
  proxy adds it. A page that ships to other people must use such a proxy: a key in a browser can
  be read by anyone who opens the page.
- `scriptedModel()` runs the analyst without a provider, for tests and demos.
- `limits` caps turns, tool calls, tokens, seconds, drawings and indicators.
- `history: run.messages` continues an earlier run.
- `tools` adds tools of your own.

## How it works

`measure_market` classifies the market by fixed rules (`src/market/state.ts`) as a trend, a range,
volatile, in transition or mixed, and the result names the method to use. The market decides what
the analyst does, and the same candles always measure the same.

| Rule | How it is enforced |
| --- | --- |
| The analyst can use every drawing type. | The `draw` tool lists the types registered when the run starts. |
| It never changes the user's work. | It edits only drawings that carry its own `origin`, and only indicators the run added. |
| A bad call does no harm. | Arguments are checked first. The model gets the reason back and can correct itself. |
| A run undoes in one step. | Its edits share a `join` key. An edit by the user in between splits the step. |
| `discard()` restores the chart. | A journal records drawings, indicators, chart style and market. |
| A replay hides the future. | The tools read only the candles the replay shows, and cannot switch symbol during one. |

Indicators are Vela's built-in ones. No script runs.

## Milestones and their tests

| Milestone | Passes when | Proven by |
| --- | --- | --- |
| 2.1 Market reading | Trend, range, volatile and transition markets are each classified correctly; too few candles give no answer. | `test/market.test.ts` |
| 2.2 Tools | Every drawing type and every built-in indicator works on a real chart; bad input is refused; the user's work is untouched. | `test/tools.test.ts` |
| 2.3 Model connection | The protocol works over real HTTP with answers cut at any byte; every failure is reported or retried correctly. | `test/models.test.ts` |
| 2.4 The run | A scripted model completes an analysis, recovers from mistakes, and stops at each limit; discard restores the chart. | `test/run.test.ts` |
| 2.5 Browser | The simulated analyst completes a run on live candles, and Keep, Discard, Stop and undo work. | `playground/agent.html`, by hand |
| 2.6 Live model | A real model completes analyses of a trending, a ranging and a volatile market. | `playground/agent.html`, by hand, with a key |
| 2.7 Claude Code | Claude Code reads the chart, draws, checks a screenshot, and starts, corrects and stops the analyst; web pages are refused. | `test/control.test.ts`, and a Claude Code run on a live chart |

```sh
npx vitest run packages/vela-agent
```
