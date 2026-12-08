// REX4W_AUTOTEST=ui:<theme>:<what>[:solid|mica] — puts the UI in a state worth a screenshot
// (theme light|dark|system; what: empty | session | settings | toast | cjk | menu, or
// demo* for the README images, see autotest-demo.ts) and leaves
// the window as it is, so a PrintWindow capture can be taken. Nothing is saved.
import { settings, setSetting, settingsReady, openSettings, type ThemePref } from "../settings.svelte";
import { notify } from "../notify.svelte";
import { demoScenario, type DemoPage } from "./autotest-demo";

type Page = {
  newSession: (server: string, label: string) => Promise<unknown>;
  split: (direction: "horizontal" | "vertical") => Promise<unknown>;
  newTab: () => Promise<unknown>;
  demo: Omit<DemoPage, "split" | "openSettings">;
};

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function type(text: string) {
  const ta = document.querySelector<HTMLTextAreaElement>(".pane.focused textarea");
  if (!ta) return;
  for (const ch of text) {
    const code = ch === " " ? "Space" : /[a-z]/i.test(ch) ? `Key${ch.toUpperCase()}` : /\d/.test(ch) ? `Digit${ch}` : "";
    ta.dispatchEvent(new KeyboardEvent("keydown", { key: ch, code, bubbles: true }));
    ta.dispatchEvent(new KeyboardEvent("keyup", { key: ch, code, bubbles: true }));
  }
  ta.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", code: "Enter", bubbles: true }));
  await sleep(1200);
}

export async function uiScenario(name: string, page: Page, report: Record<string, unknown>) {
  const [, themeName = "dark", what = "session", backdrop] = name.split(":");
  await settingsReady();
  setSetting("appearance.theme", themeName as ThemePref);
  // PrintWindow can't see Mica, so captures use ":solid".
  if (backdrop === "solid" || backdrop === "mica") setSetting("appearance.backdrop", backdrop);
  if (what.startsWith("demo")) {
    await demoScenario(what, { ...page.demo, split: page.split, openSettings }, report);
    report.theme = { pref: settings["appearance.theme"], resolved: document.documentElement.dataset.theme };
    return;
  }
  if (what === "session" || what === "settings" || what === "toast") {
    await page.newSession("local", "rex4w-test-d-ui");
    await sleep(2000);
    await type("Get-Date");
    await type("echo 'Hello from Rex4Windows' '你好，世界'");
    if (what === "session") {
      await page.split("horizontal");
      await sleep(1500);
      await type("Get-ChildItem C:\\Windows -Name | Select-Object -First 6");
      await page.newTab();
      await sleep(1200);
      // Back to the first tab with the split.
      document.querySelector<HTMLButtonElement>(".tab .tab-label")?.click();
      await sleep(1200);
    }
  }
  if (what === "cjk") {
    // Chinese in the sidebar, tab, pane header, toast and terminal, with a
    // table to check that double-width characters line up.
    await page.newSession("local", "rex4w-test-d-ui 构建服务器");
    await sleep(2000);
    await type("Write-Output '中文对齐测试 Chinese alignment' '| 名称     | 状态   |' '| 构建任务 | 运行中 |' '| abcdefgh | done   |' '标点：，。！？「」——……' '繁體 日本語かな 한국어'");
    document.querySelector<HTMLElement>(".tab .tab-label")?.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    await sleep(300);
    const input = document.querySelector<HTMLInputElement>("input.edit");
    if (input) {
      input.value = "日志 logs";
      input.dispatchEvent(new Event("input", { bubbles: true }));
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    }
    notify("会话“构建服务器”正在等待输入", "info", { title: "构建", timeout: 0 });
    await sleep(1500);
    const term = Object.values((window as any).__rexTerms ?? {})[0] as any;
    report.fonts = { ui: getComputedStyle(document.body).fontFamily, terminal: term?.options?.fontFamily };
  }
  if (what === "settings") openSettings();
  if (what === "menu") {
    await page.newSession("local", "rex4w-test-d-ui");
    await sleep(2000);
    await type("Get-Date");
    await page.split("horizontal");
    await sleep(1500);
    document.querySelector<HTMLButtonElement>('.more-wrap button[aria-label="More"]')?.click();
    await sleep(500);
  }
  if (what === "toast") {
    notify("Session \"build\" is waiting for input", "info", { title: "build", timeout: 0, action: { label: "Show", run: () => {} } });
    notify("Copied 3 lines", "success", { timeout: 0 });
    notify("Attach failed: connection refused (os error 10061)", "error");
  }
  await sleep(800);
  report.theme = { pref: settings["appearance.theme"], resolved: document.documentElement.dataset.theme, backdrop: document.documentElement.dataset.backdrop };
  report.tabs = document.querySelectorAll(".tab").length;
  report.panes = document.querySelectorAll(".pane").length;
}
