// Whether a Claude Code or Codex pane can take a message now, for the two that send by themselves: a
// message to many panes (announce) and AutoFix. Read from the server each time (events may not
// come for sessions not on screen).
import { tailText } from "./termText";
import { promptBox } from "./agentPrompt";
import { agentIn } from "./agents";
import { status } from "./status.svelte";

type Pane = { server: string; session: string; block: string };

/** Its input box as it is now; null when none shows (a question, another program). */
export const promptOf = async (t: Pane) => promptBox(await tailText(t.server, t.session, t.block, 16000, "vt"));

/** "ready", in the middle of a turn, or asking something. */
export async function agentTurn(t: Pane): Promise<"ready" | "working" | "asking"> {
  await status.loadBlock(t.server, t.session, t.block);
  const own = status.ownState(t.server, t.session, t.block);
  if (own === "waiting") return "asking";
  if (own !== "working") {
    // A Codex that reports its status is believed, as Claude Code is; one too old to is read from its screen.
    if (agentIn(t.server, t.session, t.block)?.id !== "codex" || status.get(t.server, t.session, t.block)?.app) return "ready";
    const b = await promptOf(t).catch(() => null);
    return !b ? "asking" : b.busy ? "working" : "ready";
  }
  // It also says "working" while it only waits for background tasks: its input box tells.
  // Twice, so a moment between two steps of a turn isn't taken for the end of it.
  for (let i = 0; i < 2; i++) {
    if (i) await new Promise((r) => setTimeout(r, 600));
    const b = await promptOf(t).catch(() => null);
    if (!b || b.busy) return "working";
  }
  return "ready";
}

/** Whether the user has text in its input box they haven't sent: a message would go along with it. */
export async function hasDraft(t: Pane): Promise<boolean> {
  return !!(await promptOf(t))?.text;
}

export const DRAFT = "there is an unsent draft in its input box";
