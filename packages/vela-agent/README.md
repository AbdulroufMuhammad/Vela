# vela-agent

An AI analyst for a Vela chart. Claude reads the market through tools, draws its analysis on the
chart, discusses it with you, and ends with a conclusion you can check later. It places no orders.

The package is private to this repository and runs from source. It uses only Vela's public API;
`npm run lint` enforces that.

## Try it

You need [Claude Code](https://code.claude.com), signed in. The analyst runs on its login, so there
is no API key to enter.

```sh
npm run playground   # then open http://localhost:5190/agent.html
```

Ask in the panel beside the chart: "Analyze this chart", "Is there a trade here?", "Mark the key
levels". You see each step as it is taken. Keep or discard what an answer changed on the chart,
stop it at any time, and pick the model under the message. The plus sign starts a new chat.

Each message starts Claude Code on your computer (`scripts/claude-analyst.mjs`) with the chart's
tools and Twelve Data's, and nothing else: no shell, no files, no web, and none of your own
settings or hooks. It counts toward your Claude plan. The server answers pages on this computer only.
Set `VELA_CLAUDE` to the command's path when it is not on your `PATH`.

## Add stocks, forex and gold

Without a key, the chart shows crypto. A free [Twelve Data](https://twelvedata.com) API key adds
about 13,000 US stocks and ETFs, currency pairs and metals:

1. Create a free account on twelvedata.com and copy your API key.
2. In the repository, create the file `.env.local` with one line: `TWELVE_DATA_API_KEY=your-key`.
3. Reload the page and search for `AAPL`, `EUR/USD` or `XAU/USD` (gold).

The key stays on your computer: Git ignores the file, and the playground's server adds the key to
requests (`scripts/twelve-data.mjs`), so the page never holds it. If a market is missing, open the
browser console: it says why Twelve Data is off.

The free plan allows 8 credits a minute and 800 a day. A chart costs one credit to open and one
every two minutes while its market trades and the page is visible; an analysis costs about 2 to 5.
When the minute's credits are used up, the chart waits for the next ones.

## Give Claude the news

The analyst can also read company news, earnings and fundamentals from Twelve Data. That is a
separate sign-in, for Claude itself. `.mcp.json` declares the server; you sign in once:

1. Run `claude` in the repository and approve its servers.
2. Run `claude mcp login twelvedata` there and sign in in the browser.

The panel then shows "News on" in green. It uses the same account's credits.

## Drive the chart from a terminal

The playground serves an MCP address, `http://localhost:5190/mcp`, and `.mcp.json` points Claude
Code to it. With the page open, start `claude` in the repository, approve the `vela` server, and ask
for what you want: "switch to 4 hours and mark the range". Its steps show in the panel.

It gets every analyst tool, plus `screenshot`, `keep_changes` and `discard_changes`. It works on the
page opened last, and waits while that page's own analyst is at work. The address accepts programs
on this computer only, never web pages.

## Use the parts

- `ChartControl` puts a chart in the hands of any agent that has its own loop: `specs()` lists the
  tools, `call()` runs one, and `begin()` starts a turn whose changes can be taken back together.
- `analystPanel()` (`@luxalgo/vela-agent/panel`) is the chat, as a side panel to register. Give it a
  backend that answers a message with events.
- `analyze()` runs the analyst in the page, without Claude Code, on a model you connect with
  `openAICompatible()`. `scriptedModel()` stands in for a model in tests. A page that ships to other
  people must reach its model through a proxy: a key in a browser can be read by anyone.

```ts
const run = analyze({ chart, model, task: 'Where is the trend likely to pause?' });
await run.done; // never rejects
if (run.status === 'completed') console.log(run.conclusion);
await run.discard(); // or run.keep()
```

## How it works

`measure_market` classifies the market by fixed rules (`src/market/state.ts`) as a trend, a range,
volatile, in transition or mixed, and the result names the method to use. The market decides what
the analyst does, and the same candles always measure the same.

The model does not guess from a picture. Each thing an analyst looks for is measured by its
definition, on any timeframe, without moving the chart:

| Tool | What it answers |
| --- | --- |
| `read_timeframes` | What the bigger timeframes say, and the price that would turn each. |
| `market_structure` | Higher highs or lower lows, breaks of structure, changes of character. |
| `find_liquidity` | Equal highs and lows, stop sweeps, open gaps, order blocks, the previous day and week. |
| `volume_profile` | Where volume traded: point of control, value area, thin prices. |
| `find_divergences` | Swings on which price and momentum disagree. |
| `find_patterns` | Tops, bottoms, head and shoulders, triangles, wedges, channels, candle patterns. |
| `find_confluence` | The prices where independent reasons meet, strongest first. |
| `test_idea` | Whether a trade idea's distances paid on this market's own past candles. |

The rules it works under:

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
| 3.1 Analysis tools | Each tool finds a planted case and stays quiet without one; other timeframes work; a replay hides the future on all of them. | `test/study.test.ts` |
| 3.2 Claude | A message starts Claude Code with the chart's tools only; its answer arrives whole however it is cut; stop, follow-up and every failure work; two pages do not mix. | `test/claude.test.ts` |
| 3.3 Chat | Steps, text and conclusion show as they arrive; changes can be kept or taken back; a terminal agent and the chat never draw at once. | `test/panel.test.ts`, `test/control.test.ts`, and the page in a browser |
| 3.4 News | It is offered to Claude, and the panel says whether it is signed in and how to connect it. | `test/claude.test.ts`, `test/panel.test.ts` |
| 3.5 Live | Claude completes analyses of trending, ranging and turning markets that differ in method and read well. | `playground/agent.html`, by hand |
| 4.1 More markets | Candles of stocks, currencies and metals are complete and in order; weekends and holidays are right; the credit budget is never passed. | `test/twelvedata-provider.test.ts` |
| 4.2 The key | It reaches Twelve Data and nobody else: not the page, another site or another computer. | `test/twelve-data-relay.test.ts` |
| 4.3 Live | Claude finds, charts and analyzes a stock, a currency pair and gold. | `playground/agent.html`, by hand |

```sh
npx vitest run packages/vela-agent test/twelve
```
