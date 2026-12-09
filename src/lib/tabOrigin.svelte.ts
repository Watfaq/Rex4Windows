// Which tabs the user opened and which an agent opened (Claude Code or a
// script running `rex run --label …` inside a pane). Rex records no creator
// for a window, so: a tab this app made (session.new_window, session.create)
// or whose pane the user renamed here is the user's; one the user marked by
// hand is what they said; otherwise a tab whose window has no name of its
// own while its panes were named when they were made (what `rex run --label`
// does; this app never names a new pane) is an agent's.
import { settings } from "./settings.svelte";
import { callWatchers, type Win } from "./rex";

type Kind = "mine" | "agent";
const KEY = "rex4w.tabOrigin";
const MAX = 3000;

function load(): Record<string, Kind> {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? "{}") ?? {};
  } catch {
    return {};
  }
}

class TabOrigin {
  /** `${server}|${window_id}` or `${server}|b:${block_id}` → kind. */
  known = $state<Record<string, Kind>>(load());

  private save() {
    const keys = Object.keys(this.known);
    if (keys.length > MAX) for (const k of keys.slice(0, keys.length - MAX)) delete this.known[k];
    try {
      localStorage.setItem(KEY, JSON.stringify(this.known));
    } catch {}
  }

  private put(k: string, v: Kind) {
    if (this.known[k] === v) return;
    this.known[k] = v;
    this.save();
  }

  /** Every call this app makes passes here: what it creates or renames is the user's. */
  note(server: string, method: string, payload: any, result: any) {
    if (method === "session.new_window" && result?.window_id) this.put(`${server}|${result.window_id}`, "mine");
    else if (method === "session.create") for (const w of result?.initial_windows ?? []) w?.window_id && this.put(`${server}|${w.window_id}`, "mine");
    else if (method === "session.set_block_label" && payload?.block_id && payload?.label) this.put(`${server}|b:${payload.block_id}`, "mine");
    else if (method === "session.set_window_label" && payload?.window_id && payload?.label) this.put(`${server}|${payload.window_id}`, "mine");
  }

  /** The user says what it is (the tab menu). */
  mark(server: string, window_id: string, kind: Kind) {
    this.put(`${server}|${window_id}`, kind);
  }

  isAgent(server: string, w: Win): boolean {
    const k = this.known[`${server}|${w.window_id}`];
    if (k) return k === "agent";
    if (w.label && w.label !== `Window ${w.window_id.slice(-8)}` && w.label !== "Window") return false;
    const blocks = w.layers.flatMap((l) => l.blocks ?? []);
    if (!blocks.length) return false;
    return blocks.every((b) => {
      if (this.known[`${server}|b:${b.block_id}`]) return false;
      const l = b.label ?? "";
      if (!l || l === `Block ${b.block_id.slice(-8)}` || l === "shell" || l === (b.flavor ?? "").split(".").pop()) return false;
      return true;
    });
  }

  /** Grouping on (the setting) and this tab an agent's. */
  grouped(server: string, w: Win): boolean {
    return settings["tabs.groupAgent"] && this.isAgent(server, w);
  }
}

export const tabOrigin = new TabOrigin();
callWatchers.push((s, m, p, r) => tabOrigin.note(s, m, p, r));
