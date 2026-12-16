// Self-test o-open (scripts/run-o.ps1): `rex open` reaching this window. The real CLI
// is typed into a terminal of a throwaway server: an image and a Markdown file are
// previewed, a binary file is downloaded to Downloads\Rex\<server> (and its opening
// printed, not done), a web link goes to the (swapped) link opener, a missing file
// is an error rather than a timeout, and an action this client doesn't have is
// answered not_supported at once. Only its own session; never the user's.
import { invoke } from "@tauri-apps/api/core";
import { rex } from "./rex";
import { setLinkOpener } from "./termLinks";
import type OpenRequests from "./OpenRequests.svelte";

type Out = Record<string, any>;
type Ctx = {
  newSession: (server: string, label?: string | null) => Promise<void>;
  current: () => { server: string; session_id: string } | null;
  focusedBlock: () => string | null | undefined;
  clientId: () => string;
  requests: () => OpenRequests;
};

const S = "local";

async function until<T>(f: () => T | Promise<T>, ms = 20000, step = 150): Promise<T | undefined> {
  for (let t = 0; t < ms; t += step) {
    const v = await f();
    if (v) return v;
    await new Promise((r) => setTimeout(r, step));
  }
  return undefined;
}
function check(r: Out, name: string, ok: boolean, detail?: unknown) {
  (r.checks ??= {})[name] = ok;
  if (!ok) (r.failed ??= []).push(detail === undefined ? name : `${name}: ${JSON.stringify(detail)}`);
}

export async function autotestO(_name: string, out: Out, c: Ctx) {
  const r: Out = {};
  out.o = r;
  const opened: string[] = [];
  setLinkOpener(async (u) => void opened.push(u));
  let sid = "";
  try {
    const downloads = await invoke<string>("rex_download_dir");
    const scratch = downloads.replace(/[\\/]downloads[\\/]?$/i, "") + "\\scratch";
    const target = (await invoke<{ target?: string }>("rex_cli_target", { server: S })).target ?? "";
    r.paths = { downloads, scratch, target };
    await c.newSession(S, "rex4w-test-o");
    sid = c.current()!.session_id;
    const block = (await until(() => c.focusedBlock()))!;
    const screen = async () =>
      ((await rex.call(S, "com.superlogical.terminal.format", { session_id: sid, block_id: block, args: { format: "text", trim: true } })).content ?? "") as string;
    await until(async () => /[>$#]\s*$/.test(await screen()));
    const pwsh = /^PS /m.test(await screen());
    r.shell = pwsh ? "pwsh" : "cmd";
    const exe = "C:\\Program Files\\Rex Server\\rex.exe";
    const type = (arg: string) => {
      const cmd = pwsh
        ? `& '${exe}' -S '${target}' open '${arg}'\r`
        : `"${exe}" -S "${target}" open "${arg}"\r`;
      return rex.call(S, "com.superlogical.terminal.write", { session_id: sid, block_id: block, args: { data: cmd } });
    };
    const req = () => c.requests().snapshot();
    const answered = async (n: number) => until(() => req().log.filter((e: any) => "result" in e || "error" in e).length >= n, 25000);

    // An image: previewed in the app.
    await type(`${scratch}\\shot.png`);
    await answered(1);
    let s = req();
    r.image = s.log[0];
    check(r, "image request is client.url.open", s.log[0]?.action === "client.url.open", s.log[0]);
    check(r, "image url is a file URL", /^file:/i.test(s.log[0]?.args?.url ?? ""), s.log[0]?.args);
    check(r, "image previewed", s.previews[0]?.kind === "image" && s.viewOpen, s);
    check(r, "image answered", !!s.log[0]?.result?.shown, s.log[0]);
    // Close it; the Markdown file next.
    c.requests().closePreview();
    await until(() => !req().viewOpen || req().previews.length === 0, 3000);
    await type(`${scratch}\\notes.md`);
    await answered(2);
    s = req();
    check(r, "markdown previewed", s.previews.some((p: any) => p.path.endsWith("notes.md") && p.kind === "text"), s.previews);

    // A binary file: downloaded under Downloads\Rex\<host>, opening printed.
    await type(`${scratch}\\data.bin`);
    await answered(3);
    s = req();
    const bin = s.log[2];
    r.binary = bin;
    check(r, "binary downloaded", typeof bin?.result?.downloaded === "string" && /[\\/]Rex[\\/]/.test(bin.result.downloaded), bin);

    // A web link.
    await type("https://example.com/rex4w-test-o");
    await answered(4);
    check(r, "web link opened", opened.includes("https://example.com/rex4w-test-o"), { opened, log: req().log[3] });

    // A missing file: the CLI refuses it itself, without asking this client.
    await type(`${scratch}\\missing.png`);
    check(r, "cli refuses a missing file", !!(await until(async () => /no such file/.test(await screen()), 10000)));
    // One that goes missing after the CLI looked: answered with an error at once.
    const gone = await rex
      .call(S, "client.perform", { client_id: c.clientId(), action: "client.url.open", args: { url: `file:///${scratch.replace(/\\/g, "/")}/missing.png` }, timeout_ms: 20000 })
      .then(
        () => "performed",
        (x) => String(x),
      );
    s = req();
    r.missing = { gone, log: s.log[4] };
    check(r, "missing file is an error", gone !== "performed" && s.log.length === 5 && !!s.log[4]?.error, r.missing);
    await new Promise((x) => setTimeout(x, 1500));
    r.screen = (await screen()).split("\n").slice(-14).join("\n");
    check(r, "cli never timed out", !/timed? ?out/i.test(r.screen), r.screen);

    // An action this client doesn't have: not_supported, quickly.
    const t0 = performance.now();
    const e = await rex.call(S, "client.perform", { client_id: c.clientId(), action: "pane.nope", timeout_ms: 20000 }).then(
      () => "performed",
      (x) => String(x),
    );
    r.unknown = { e, ms: Math.round(performance.now() - t0) };
    check(r, "unknown action refused fast", /not_supported/.test(e) && performance.now() - t0 < 5000, r.unknown);
  } catch (e) {
    r.error = `${e}`;
  } finally {
    setLinkOpener(null);
    if (sid) await rex.call(S, "session.destroy", { session_id: sid }).catch(() => {});
    r.ok = !r.error && !(r.failed?.length);
  }
}
