// Claude, through the Claude Code installed on this computer (scripts/claude-analyst.mjs starts it),
// over the connection hot reload keeps open.
import type { AnalystBackend, AnswerEvent } from "../packages/vela-agent/src/panel";

type Hot = NonNullable<ImportMeta["hot"]>;

/** `test`: the case of the replay test every message of this page belongs to. */
export function claudeBackend(hot: Hot, test?: string): AnalystBackend {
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
  return {
    ask(request, onEvent) {
      const id = String((asked += 1));
      waiting.set(id, onEvent);
      hot.send("claude:ask", { id, ...request, ...(test ? { test } : {}) });
      return { stop: () => hot.send("claude:stop") };
    },
  };
}
