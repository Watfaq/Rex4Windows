// Starting Claude Code or Codex as a new terminal's own program (nothing is typed), with a shell
// left in the same folder once the agent ends.
import { invoke } from "@tauri-apps/api/core";
import { AGENTS, type AgentId } from "./agents";
import { rex } from "./rex";

/** What a new session or tab starts with. */
export type Program = "terminal" | AgentId;
export const isAgentName = (p: string | undefined): p is AgentId => !!p && p in AGENTS;

/** Where the terminal runs: the server's OS and, on Windows, the PowerShell it has. */
export type Where = { windows: boolean; powershell?: string };

// What sh runs. `set -m` gives the agent a process group of its own, so Rex sees it (not sh) in
// front; the trap, because sh ends itself when Ctrl+C ended the agent. Ctrl+Z has no shell to go
// back to: the agent goes on (145-148: stopped by SIGSTOP or SIGTSTP, on Linux and macOS). No single quotes in here: see WSL_LOGIN.
const thenShell = (cmd: string) => `trap : INT; set -m; ${cmd}; while case $? in 14[5-8]) true;; *) false;; esac; do fg >/dev/null; done; exec "\${SHELL:-/bin/sh}" -l`;
// `wsl.exe -e` starts no shell, so the account's is looked up. It runs the script in $0 as a login
// and interactive one: the agents' folder is often only on the PATH of ~/.zshrc or ~/.bashrc.
const WSL_LOGIN = `SHELL="\${SHELL:-$(getent passwd "$(id -un)" | cut -d: -f7)}"; export SHELL="\${SHELL:-/bin/sh}"; exec "$SHELL" -lic "exec sh -c '$0'"`;

/** The options of a shell (`base`: a folder, or a WSL shell's wsl.exe command) turned into those of
 * a terminal that runs `cmd` (an agent) there and then a shell. */
export function agentOptions(where: Where, base: Record<string, unknown>, cmd: string): Record<string, unknown> {
  const argv = base.command as string[] | undefined;
  if (argv?.length) {
    // A WSL shell on This PC: wsl.exe -d <distro> --cd <folder>.
    if (/(^|[\\/])wsl(\.exe)?$/i.test(argv[0])) return { ...base, command: [...argv, "-e", "sh", "-c", WSL_LOGIN, thenShell(cmd)] };
    return base;
  }
  if (where.windows) return { ...base, shell: "none", command: [where.powershell ?? "powershell.exe", "-NoLogo", "-NoExit", "-Command", cmd] };
  // Rex runs it through the account's shell, which reads its startup files first (PATH).
  return { ...base, command: ["sh", "-c", thenShell(cmd)], interactive: true };
}

/** Whether a terminal's command (of a saved layout) starts an agent itself. */
export const startsAgent = (command: string[] | undefined) =>
  !!command?.length && (/(^|[\\/])(claude|codex)(\.exe)?$/i.test(command[0]) || /(^|; )(claude|codex)(;|$)/.test(command[command.length - 1]));

/** What to run or type for an agent: its name, in self-tests a stand-in. */
export const agentCmd = (agent: AgentId): string => (window as any).__rexAgentCmd ?? agent;

let powershell: Promise<string> | undefined;
const windows = new Map<string, boolean>();

/** agentOptions for a server: its OS is asked once. PowerShell 7 is only known to be there on This PC. */
export async function agentOptionsOn(server: string, kind: string, base: Record<string, unknown>, agent: AgentId): Promise<Record<string, unknown>> {
  let win = kind === "local" ? true : kind === "wsl" ? false : windows.get(server);
  if (win === undefined) {
    const v = await rex.call<{ platform?: string }>(server, "server.version");
    win = `${v?.platform ?? ""}`.startsWith("windows");
    windows.set(server, win);
  }
  if (kind === "local") powershell ??= invoke<string>("rex_powershell").catch(() => "powershell.exe");
  return agentOptions({ windows: win, powershell: kind === "local" ? await powershell : undefined }, base, agentCmd(agent));
}
