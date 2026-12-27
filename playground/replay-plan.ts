import { replayCases } from "../packages/vela-agent/src/replay";

/**
 * Fixed before the first case ran, and not to be changed because of a result. The dates lie after
 * what the models learned from, so that none can remember them.
 */
export const CASES = replayCases({
  tickers: ["BTCUSDT", "ETHUSDT", "SOLUSDT", "XRPUSDT", "BNBUSDT", "ADAUSDT", "DOGEUSDT", "LINKUSDT"],
  timeframe: "60",
  from: Date.UTC(2026, 10, 2),
  everyHours: 29,
  count: 40,
});
