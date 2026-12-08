// Theme sync: tell the server which colors this app draws a terminal with, so
// programs that ask the terminal (OSC 10/11/4 color queries, the light/dark
// scheme) get the app's light or dark theme.
//
// There is no client-wide theme method in the Rex API (rex 1.0.1, api_revision
// 31); the per-terminal block method is `com.superlogical.terminal.set_theme`
// `{foreground, background, cursor, palette: ["index=RRGGBB"], scheme}`. It
// applies at once if this client owns the block or nobody does, otherwise when
// this client becomes the owner. The server echoes it on the data stream as a
// `theme` message.
import { rex } from "./rex";
import { terminalTheme } from "./terminalTheme";

const ANSI = [
  "black", "red", "green", "yellow", "blue", "magenta", "cyan", "white",
  "brightBlack", "brightRed", "brightGreen", "brightYellow", "brightBlue", "brightMagenta", "brightCyan", "brightWhite",
] as const;

export function themeArgs(scheme: "light" | "dark") {
  const t = terminalTheme(scheme) as Record<string, string | undefined>;
  return {
    foreground: t.foreground,
    background: t.background,
    cursor: t.cursor,
    palette: ANSI.flatMap((name, i) => (t[name]?.startsWith("#") ? [`${i}=${t[name]}`] : [])),
    scheme,
  };
}

export function pushTheme(server: string, session: string, block: string, scheme: "light" | "dark") {
  return rex.call(server, "com.superlogical.terminal.set_theme", { session_id: session, block_id: block, args: themeArgs(scheme) });
}
