// Back / forward through the server's focus history, one step at a time
// (Ctrl+Alt+Left / Ctrl+Alt+Right, the mouse's back/forward buttons, the
// toolbar arrows and the palette). Like the Ctrl+Tab switcher (MruSwitcher)
// but without an overlay.
//
// Back asks focus_history.reverse for the next older place, passing the
// cursor from the step before, so repeated Backs walk further back; the
// server moves focus itself. The places walked through are kept as a trail,
// so Forward (and Back again after Forward) refocuses them with
// session.focus_block. Focusing something any other way starts a new trail.
import { rex } from "./rex";
import type { Place } from "./MruSwitcher.svelte";

type Deps = {
  /** The server on screen. */
  server: () => string | null;
  /** Where focus is now. */
  origin: () => Place | null;
  /** Show a place that may be in another session. */
  onjump: (server: string, place: Place) => unknown;
};

const same = (a: Place | null | undefined, b: Place | null | undefined) =>
  !!a && !!b && a.session_id === b.session_id && (a.block_id ?? null) === (b.block_id ?? null);

export class FocusNav {
  /** trail[0] is where the walk started; higher indexes are older places. */
  trail = $state<Place[]>([]);
  index = $state(0);
  exhausted = $state(false);
  private srv = "";
  private cursor: number | undefined;
  private movedAt = 0;
  private chain: Promise<unknown> = Promise.resolve();

  constructor(private deps: Deps) {}

  /** Whether focus is still where this walk put it (else a new walk starts). */
  private onTrail() {
    if (!this.trail.length || this.deps.server() !== this.srv) return false;
    const here = this.deps.origin();
    // The view may not have caught up with a step that just happened.
    return same(here, this.trail[this.index]) || Date.now() - this.movedAt < 1500;
  }

  get canBack() {
    return !this.trail.length || this.index < this.trail.length - 1 || !this.exhausted || !this.onTrail();
  }
  get canForward() {
    return this.index > 0 && this.onTrail();
  }

  private run(f: () => Promise<void>) {
    return (this.chain = this.chain.then(f).catch((e) => console.warn("focus nav", e)));
  }

  private async show(p: Place, refocus: boolean) {
    this.movedAt = Date.now();
    if (refocus && p.block_id)
      await rex.call(this.srv, "session.focus_block", { session_id: p.session_id, block_id: p.block_id });
    await this.deps.onjump(this.srv, p);
  }

  back() {
    return this.run(async () => {
      if (!this.onTrail()) {
        const s = this.deps.server(),
          o = this.deps.origin();
        if (!s || !o) return;
        this.srv = s;
        this.trail = [o];
        this.index = 0;
        this.cursor = undefined;
        this.exhausted = false;
      }
      if (this.index < this.trail.length - 1) {
        this.index++;
        return this.show(this.trail[this.index], true);
      }
      if (this.exhausted) return;
      const r = await rex.call(this.srv, "focus_history.reverse", this.cursor === undefined ? {} : { cursor: this.cursor });
      if (!r?.reversed) {
        this.exhausted = true;
        return;
      }
      this.cursor = r.cursor;
      const p: Place = { session_id: r.session_id, window_id: r.window_id, block_id: r.block_id };
      this.trail.push(p);
      this.index = this.trail.length - 1;
      await this.show(p, false);
    });
  }

  forward() {
    return this.run(async () => {
      if (!this.canForward) return;
      this.index--;
      await this.show(this.trail[this.index], true);
    });
  }

  /** For self-tests. */
  snapshot() {
    return { index: this.index, exhausted: this.exhausted, trail: this.trail.map((p) => p.block_id?.slice(-6)) };
  }
}
