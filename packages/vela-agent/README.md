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

## How it finds a strategy

The analyst is not tied to one way of trading. For each analysis it chooses by what this market did:

1. It measures the kind of market there is now.
2. `find_strategies` runs ready-made strategies over up to 3,000 past candles, fees included: trend
   pullback, breakout, squeeze breakout, breakout retest, range edge, sweep reversal, stretched return
   and momentum candle, each long and short. It ranks them by their results in this kind of market.
3. When none fits, the analyst writes its own rules and tests them with `test_strategy`. For example:
   enter when `close > highest(20)[1]` and `atr_rank(100) < 25`, stop at `swing_low(3)`.
4. It gives one setup for the path it expects, and says what to do if the market goes the other way.
   An idea can wait for a candle to close beyond a price first.

A rule sees only its candle and earlier ones, so a test cannot use hindsight. A strategy counts as
`strong` only when its result beats what luck gives after that many tries.

**Stops.** The stop goes behind the nearest turning point that proves the idea wrong, and the
conclusion shows its distance in percent. When every sound stop is wide, the analyst looks for a better
entry on the timeframe below. A nearer stop is not better by itself. On 42 charts, breakout retests
with a stop of 0.5 average candles won 15% and lost 0.09R on average. With 1.5 average candles, they
won 36% and broke about even.

**Reward for the risk.** `plan_trade` tries every mix of entry, stop and target that has turning points
behind it. It drops what clearly did worse from past moments and puts the highest ratio first. We
tested this choice on later candles of 78 charts, at the signals of the ready-made strategies. A typical
plan aimed for 4.5 to 1 and won about 1 trade in 5. The average result, −0.05R, was about the same as
that of a plain stop of 1.5 average candles with a 2 to 1 target. A high ratio means a few big wins
and long runs of losses, not more profit. The test did not cover stops from the timeframe below.

**What to expect.** We tested the picking on 30 crypto charts that were not used to build it, with
0.1% costs, always on candles that came after the pick:

| | Trades | Average result |
| --- | --- | --- |
| Every signal of every strategy | 29,781 | −0.05R |
| Strategies the tool picked | 1,845 | +0.04R, ±0.04R |
| Strategies the tool called losing | 5,695 | −0.09R |

Picking is better than not picking, but these results do not prove a profit. No tool here predicts
direction: the lean of similar past moments was right 15 times out of 28. The price ranges do hold:
half of the outcomes fell in the range given for half of them, and 85% in the range given for 80%.
`find_strategies` repeats the test of the picking on your market and tells the analyst the result.

The track record adds up results by strategy too.

## See how its calls went

Every analysis that ends with a conclusion is kept, with the price and the time it was made. The
clock button at the top of the panel opens the track record: how often the direction was right
against the confidence claimed, what the trade ideas made, and every call. Select a call to see its
market at that time.

The rules are fixed (`src/record/score.ts`), so neither you nor the analyst grades the work:

- **Direction** is right when price moves 2 average candles (ATR) its way before it moves as far
  against it, within 50 candles of its timeframe. Guessing gives 50%. Neutral calls claim nothing.
- **A trade idea** counts from its entry, then ends at its stop or its target. The result is in
  multiples of its risk: −1R is a full loss. Where a candle leaves open what came first, it is a
  loss. Fees are not included.

To build a record sooner, start a replay at a past date and ask for an analysis there: it is scored
as soon as the replay ends. During a replay, nothing from after its last candle is shown to you or
to the analyst. A model may still remember a past market, so replays are marked, and you can view
live calls alone.

Claude reads its record before each analysis and adjusts its confidence. Calls are kept in
`.vela/calls.jsonl` on your computer, which Git ignores. Calls you discard from the chart stay in the
record. A stock split after a call makes its prices wrong for that call.

## Test Claude on past charts

Waiting for enough live calls takes weeks. The replay test gives a first picture sooner: Claude
analyzes 40 hourly crypto charts that each end at a past date, and its calls are scored on what
came next. Start the playground, open `http://localhost:5190/replay.html`, and select **Start**.

- **It uses your Claude plan.** Three analyses run at a time, for a minute or two each. The test stops
  after 40, and **Pause** stops it sooner. Results are kept, so you can close the page and go on later.
- **Claude cannot see what came next.** Later prices are not hidden but absent: the chart's data ends
  at the date. There is no news, no Twelve Data and no record of the other cases. The dates lie after
  what the models learned from.
- **Nobody picks the results.** The charts, dates and rules are fixed in `playground/replay-plan.ts` and
  `src/replay`. Each chart gets one try, and its first answer counts.

The page sets Claude beside three rules on the same charts, after 0.1% costs: with the last 50 candles,
against them, and on Claude's side but with a plain stop and target. The last one shows whether
Claude's entries and stops help. The column on the right gives how far Claude is ahead per chart,
with its 95% range. If that range includes 0, the test does not tell the two apart. Forty charts can
show a big difference, not a small one.

**The first result (December 27, 2026, Claude Opus).** Claude showed no edge. Its direction was right in
17 of 33 settled calls (52%), and it claimed 52% on average. It had 32 trade ideas: 22 never reached their
entry, and of the 10 that did, 2 won, for −5.0R together. The plain trade on its side made −3.3R, the trend
rule −20.2R and the rule against the trend +2.3R. Every range of the lead includes 0. A second scorer
that shares no code with the page gave the same totals.

The results are in `.vela/replay.jsonl`, and every step Claude took is in `.vela/replay/`. To run the
test again, move both away first.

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
| `find_strategies` | Which of 16 ready-made strategies paid in this kind of market, and what each waits for now. |
| `test_strategy` | How a strategy that the analyst writes itself did on this market's past. |
| `market_outlook` | How far price may go, and the odds of touching a price. |
| `plan_trade` | The entry, stop and target with the most reward for the risk that the past supports. |
| `test_idea` | Whether a trade idea's distances paid on this market's own past candles, and which nearer or farther stops have a turning point behind them. |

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
| 5.1 Track record | Every conclusion is kept, and each scoring rule gives the planted outcome; a replay hides later results. | `test/record.test.ts`, `test/record-file.test.ts` |
| 5.2 The view | It shows every call, the sums, and how little a few results prove; a call opens on the chart. | `test/record.test.ts`, and the page in a browser |
| 5.3 Claude reads it | It gets its results and last calls on the market, and speaks of them. | `test/record.test.ts`, and by hand |
| 6.1 Strategies | Any rule is tested without hindsight, a planted edge is found, and chance is not called an edge. | `test/strategy.test.ts` |
| 6.2 Outlook | It finds what followed similar moments, and its ranges hold on markets it was not built on. | `test/strategy.test.ts`, and on 30 real charts |
| 6.3 Setup | A trade idea names its strategy and evidence, can wait for a close, and is scored that way. | `test/tools.test.ts`, `test/record.test.ts`, `test/panel.test.ts` |
| 6.4 Stops | Every place with a reason for a stop is found and priced, and a needlessly wide one is called out; the best plan comes first. | `test/study.test.ts` |
| 6.5 Live | Claude gives different markets different strategies. | `playground/agent.html`, by hand |
| 7.1 Replay test | A sealed chart has no later candle on any timeframe; the limit holds across restarts; each case gets one try. | `test/replay.test.ts`, `test/replay-ledger.test.ts` |
| 7.2 Comparison | Claude and the rules are scored on the same prices, from the same moment, after the same costs. | `test/replay.test.ts` |
| 7.3 Results | Forty analyses are scored, with no later price in any step. | `playground/replay.html`, by hand |

```sh
npx vitest run packages/vela-agent test/twelve
```
