# Pull requests in the right panel and the key bar (src/lib/autotestPR.ts):
# two temp git repositories under %TEMP%\rex4w-test-pr (one whose branch "has"
# a PR, one without); a stand-in gh (REX4W_GH) that prints what gh would and
# keeps what was done (comments, reviews, re-runs, merges) in a state file, so
# nothing reaches GitHub; a stand-in Claude Code (a script under a claude-code
# folder that sets its title) with a session record that links PRs #77 and #78
# (REX4W_CLAUDE_DIR); a stand-in Codex that created PR #79 (REX4W_CODEX_HOME);
# and a script that prints the bytes it reads. The overrides are honoured only in self-tests. Removed afterwards.
param([string]$Exe = "$PSScriptRoot\..\src-tauri\target\debug\rex4windows.exe")
$d = "$env:TEMP\rex4w-test-pr"
Remove-Item -Recurse -Force $d -ErrorAction SilentlyContinue
foreach ($r in "withpr", "nopr") {
  New-Item -ItemType Directory -Force "$d\$r" | Out-Null
  git -C "$d\$r" init -q -b feature/login 2>$null
}
$d = (Get-Item $d).FullName
# A worktree of withpr on its own branch, with a change in it: where the stand-in Claude Code session works.
Set-Content "$d\withpr\README.md" "hello"
git -C "$d\withpr" add README.md 2>$null
git -C "$d\withpr" -c user.name=t -c user.email=t@example.invalid -c commit.gpgsign=false commit -q -m init 2>$null
git -C "$d\withpr" worktree add -q -b feature/wt "$d\wt" 2>$null
Add-Content "$d\wt\README.md" "changed in the worktree"
@'
const fs = require("fs"), path = require("path");
const statePath = path.join(__dirname, "ghstate.json");
const st = fs.existsSync(statePath) ? JSON.parse(fs.readFileSync(statePath, "utf8")) : { comments: [], reviews: [], rerun: false, merged: "", threads: [
  { path: "src/main.rs", line: 2, startLine: null, diffSide: "RIGHT", isResolved: false, isOutdated: false, comments: { nodes: [{ author: { login: "rev" }, body: "Why **rex** here?", createdAt: "2026-12-08T09:00:00Z", diffHunk: "@@ -1,2 +1,3 @@\n fn main() {\n-    println!(\"hello\");\n+    println!(\"hello rex\");", url: "https://github.com/example/repo/pull/42#discussion_r1" }] } },
  { path: "README.md", line: 2, startLine: null, diffSide: "RIGHT", isResolved: true, isOutdated: false, comments: { nodes: [{ author: { login: "rev" }, body: "Typo fixed", createdAt: "2026-12-08T09:30:00Z", diffHunk: "@@ -1 +1,2 @@\n # Repo\n+Now with login.", url: "https://github.com/example/repo/pull/42#discussion_r2" }] } },
] };
const save = () => fs.writeFileSync(statePath, JSON.stringify(st));
const a = process.argv.slice(2);
const flag = (f) => a.indexOf(f) >= 0 ? a[a.indexOf(f) + 1] : undefined;
const now = () => new Date().toISOString();
const num = (u) => +(/\/pull\/(\d+)/.exec(u || "") || [])[1];
const checks42 = () => [
  { __typename: "CheckRun", name: "build", workflowName: "CI", status: "COMPLETED", conclusion: "SUCCESS", detailsUrl: "https://github.com/example/repo/actions/runs/554/job/1" },
  st.rerun
    ? { __typename: "CheckRun", name: "test", workflowName: "CI", status: "IN_PROGRESS", conclusion: "", detailsUrl: "https://github.com/example/repo/actions/runs/555/job/2" }
    : { __typename: "CheckRun", name: "test", workflowName: "CI", status: "COMPLETED", conclusion: "FAILURE", detailsUrl: "https://github.com/example/repo/actions/runs/555/job/" + (st.job || 2) },
  { __typename: "StatusContext", context: "lint", state: "PENDING", targetUrl: "https://ci.example/lint" },
];
function pr(n, url) {
  if (n === 42) return {
    number: 42, title: "Fix the login bug", url, state: st.merged ? "MERGED" : st.closed ? "CLOSED" : "OPEN", isDraft: !!st.draft,
    reviewDecision: st.reviews.some((r) => r.state === "APPROVED") ? "APPROVED" : "REVIEW_REQUIRED",
    headRefName: "feature/login", baseRefName: "main", author: { login: "octo" },
    body: "Fixes the login bug.\n\n## What changed\n\n- greets **rex**\n- calls `login()`\n\n" + Array.from({ length: 30 }, (_, i) => `Line ${i + 1} of the description.`).join("\n\n") + (st.merged ? `\n\nmerged with ${st.merged}` : ""),
    updatedAt: "2026-12-09T08:00:00Z", createdAt: "2026-12-07T08:00:00Z",
    headRefOid: st.oid || "aaaa", statusCheckRollup: checks42(), additions: 3, deletions: 1, changedFiles: 2,
    files: [{ path: "src/main.rs", additions: 2, deletions: 1 }, { path: "README.md", additions: 1, deletions: 0 }],
    comments: st.comments, reviews: st.reviews,
  };
  return {
    number: n, title: n === 77 ? "Speed up the parser" : "Tidy the lexer", url, state: n === 77 ? "MERGED" : "OPEN", isDraft: false,
    reviewDecision: "APPROVED", headRefName: "parser", updatedAt: `2026-12-0${n % 9 + 1}T08:00:00Z`, baseRefName: "main", author: { login: n === 91 ? "me" : "octo" }, body: "",
    statusCheckRollup: [{ __typename: "CheckRun", name: "build", status: "COMPLETED", conclusion: "SUCCESS" }],
    files: [], comments: [], reviews: [], additions: 0, deletions: 0,
  };
}
if (a[0] === "api" && a[1] === "user" && flag("--jq") === ".login") { console.log("me"); process.exit(0); }
if (a[0] === "pr" && a[1] === "view") {
  if (a[2] && a[2].startsWith("https://")) { console.log(JSON.stringify(pr(num(a[2]), a[2]))); process.exit(0); }
  if (/nopr$/i.test(process.cwd())) { console.error('no pull requests found for branch "feature/login"'); process.exit(1); }
  console.log(JSON.stringify(pr(42, "https://github.com/example/repo/pull/42"))); process.exit(0);
}
if (a[0] === "pr" && a[1] === "diff") {
  process.stdout.write([
    "diff --git a/src/main.rs b/src/main.rs", "index 1111111..2222222 100644", "--- a/src/main.rs", "+++ b/src/main.rs",
    "@@ -1,2 +1,3 @@", " fn main() {", "-    println!(\"hello\");", "+    println!(\"hello rex\");", "+    login();", " }",
    "diff --git a/README.md b/README.md", "index 3333333..4444444 100644", "--- a/README.md", "+++ b/README.md",
    "@@ -1 +1,2 @@", " # Repo", "+Now with login.", "",
  ].join("\n"));
  process.exit(0);
}
if (a[0] === "pr" && a[1] === "comment") { const set = /^set (\w+)=(\w+)$/.exec(flag("--body")); if (set) { st[set[1]] = set[2]; save(); process.exit(0); } const as = /^as (\S+): ([^]*)$/.exec(flag("--body")); st.comments.push({ author: { login: as ? as[1] : "me" }, body: as ? as[2] : flag("--body"), createdAt: now() }); save(); console.log(a[2] + "#issuecomment-1"); process.exit(0); }
if (a[0] === "pr" && a[1] === "review") {
  st.reviews.push({ author: { login: "me" }, state: a.includes("--approve") ? "APPROVED" : "CHANGES_REQUESTED", body: flag("--body") || "", submittedAt: now() }); save(); process.exit(0);
}
if (a[0] === "pr" && a[1] === "ready" && num(a[2]) === 42) { st.draft = a.includes("--undo"); save(); process.exit(0); }
if (a[0] === "pr" && a[1] === "close" && num(a[2]) === 42) { st.closed = true; save(); process.exit(0); }
if (a[0] === "pr" && a[1] === "reopen" && num(a[2]) === 42) { st.closed = false; save(); process.exit(0); }
if (a[0] === "pr" && a[1] === "merge") { st.merged = a.find((x) => ["--squash", "--merge", "--rebase"].includes(x)); save(); process.exit(0); }
if (a[0] === "api" && a[1] === "graphql") { console.log(JSON.stringify({ data: { repository: { pullRequest: { reviewThreads: { nodes: st.threads } } } } })); process.exit(0); }
if (a[0] === "api" && a[1] === "repos/example/repo/pulls/42/reviews" && flag("--method") === "POST" && flag("--input") === "-") {
  const inp = JSON.parse(fs.readFileSync(0, "utf8"));
  st.reviews.push({ author: { login: "me" }, state: inp.event === "APPROVE" ? "APPROVED" : inp.event === "REQUEST_CHANGES" ? "CHANGES_REQUESTED" : "COMMENTED", body: inp.body || "", submittedAt: now() });
  for (const c of inp.comments || []) st.threads.push({ path: c.path, line: c.line ?? null, startLine: c.start_line ?? null, diffSide: c.side, isResolved: false, isOutdated: false, comments: { nodes: [{ author: { login: "me" }, body: c.body, createdAt: now(), diffHunk: "", url: "" }] } });
  st.lastReview = inp; save(); console.log("{}"); process.exit(0);
}
if (a[0] === "run" && a[1] === "view" && a[2] === "555" && a.includes("--log-failed") && flag("-R") === "example/repo") { console.log("test\tRun tests\tthread 'login' panicked: assertion failed: logged_in"); process.exit(0); }
if (a[0] === "run" && a[1] === "rerun" && a[2] === "555" && a.includes("--failed") && flag("-R") === "example/repo") { st.rerun = true; save(); process.exit(0); }
console.error("unexpected: " + a.join(" ")); process.exit(2);
'@ | Set-Content "$d\gh.js"
"@node `"%~dp0gh.js`" %*" | Set-Content "$d\gh.cmd"
# Stand-in Claude Code (cli.js [title] [conversation id] [bg]): sets the title as the terminal title and
# records which conversation it runs (claude\sessions\<pid>.json), as Claude Code does; draws its input
# box; a long paste shows as [Pasted text #1 +N lines], a very long one with its start and end around
# [...Truncated text #1 +N lines...], and an Enter right behind a paste is taken as part of it. Prints
# what it gets (GOT) and each message that goes (SENT, and SUM <length>:<hash> of it).
# Ctrl+A / Ctrl+B: an unsent draft in the box / empty it; Ctrl+E / Ctrl+F: a turn starts / ends;
# A copy of it under @openai\codex is the stand-in Codex: keeps its session file open and draws Codex's box.
# Ctrl+N: Enter stops working / works again; Ctrl+O: slow from now on: a paste shows up 1.5 s late, and
# two Enters after each are lost / as before; Ctrl+C ends it. "bg": says it works on background tasks.
New-Item -ItemType Directory -Force "$d\claude-code", "$d\claude\sessions" | Out-Null
@'
const fs = require("fs"), path = require("path"), C = String.fromCharCode, E = C(27), out = (s) => process.stdout.write(s);
const title = process.argv[2] || C(0x2733) + " Speed up the parser", id = process.argv[3] || "s77", bg = process.argv[4] === "bg";
const codex = /openai/.test(__dirname);
if (codex) fs.openSync(path.join(__dirname, "..", "..", "..", "codex", "sessions", "2026", "12", "08", "rollout-2026-12-08T10-00-00-" + id + ".jsonl"), "a");
else fs.writeFileSync(path.join(__dirname, "..", "claude", "sessions", process.pid + ".json"), JSON.stringify({ pid: process.pid, sessionId: id, kind: "interactive", entrypoint: "cli" }));
out(E + "]0;" + title + C(7) + E + "[?2004h");
if (bg) for (const s of ["state=working", "id=bash1:state=working"]) out(E + "]7501;" + s + ":app=claude-code" + E + C(92));
let parts = [], run = false, deaf = false, slow = false, lose = 0, n = 0, pasted = 0, drawn = 0, buf = "";
const R = C(0x2500).repeat(40), shown = () => parts.map((p) => p.show).join("");
function draw(line) {
  let s = drawn ? E + "[" + drawn + "F" + E + "[J" : "";
  if (line) s += line + "\r\n";
  const ls = codex ? [...(run ? [C(0x2022) + " Working (12s " + C(0x2022) + " esc to interrupt)"] : []), "", C(0x203a) + " " + shown(), "", "  ? for shortcuts"] : [...(run ? [C(0xb7) + " Cogitating" + C(0x2026) + " (1m 2s)"] : []), R, C(0x276f) + " " + shown(), R, "  auto mode on " + C(0xb7) + (run ? " esc to interrupt" : " 1 shell")];
  const wide = (l) => [...l].reduce((k, c) => k + (c.charCodeAt(0) > 0x2e00 ? 2 : 1), 0);
  drawn = ls.reduce((k, l) => k + Math.max(1, Math.ceil(wide(l) / (process.stdout.columns || 80))), 0);
  out(s + ls.join("\r\n") + "\r\n");
}
const cut = (t) => t.replace(/[\r\n]+/g, " ");
const sum = (t) => [...t].reduce((h, c) => (Math.imul(h, 31) + c.codePointAt(0)) | 0, 7).toString(36);
function paste(t) {
  if (slow) { pasted = Infinity; lose = 2; return setTimeout(() => put(t), 1500); }
  put(t);
}
function put(t) {
  pasted = Date.now();
  const nl = (t.match(/\r\n|\r|\n/g) || []).length;
  const text = t.replace(/\r\n?/g, "\n");
  parts.push({ text, show: t.length > 10000 ? cut(t.slice(0, 100)) + "[...Truncated text #" + ++n + " +" + nl + " lines...]" + cut(t.slice(-100)) : nl > 2 || t.length > 800 ? "[Pasted text #" + ++n + " +" + nl + " lines]" : t.replace(/[\r\n]+/g, " ") });
  draw("GOT " + JSON.stringify(E + "[200~" + t.slice(0, 4000) + E + "[201~"));
}
function key(c) {
  if (c === C(3)) process.exit(0);
  if (c === C(1)) parts = [{ text: "half a thought", show: "half a thought" }];
  else if (c === C(2)) parts = [];
  else if (c === C(5) || c === C(6)) run = c === C(5);
  else if (c === C(14)) deaf = !deaf;
  else if (c === C(15)) { slow = !slow; lose = 0; }
  else if (c === C(8) || c === C(127)) {
    const p = parts[parts.length - 1];
    if (p && p.show.startsWith("[Pasted")) parts.pop();
    else if (p && !(p.show = p.show.slice(0, -1))) parts.pop();
  } else if (c === "\r") {
    if (deaf || Date.now() - pasted < 100 || lose > 0) { if (pasted < Infinity) lose--; return draw("ENTER LOST"); }
    const t = parts.map((p) => p.text).join("");
    parts = [];
    return draw("GOT \"\\r\"" + (t ? "\r\nSENT " + JSON.stringify(t.slice(0, 4000)) + "\r\nSUM " + t.length + ":" + sum(t) + ";" : ""));
  } else if (c >= " ") parts.push({ text: c, show: c });
  draw();
}
draw();
if (process.stdin.isTTY) process.stdin.setRawMode(true);
process.stdin.setEncoding("utf8");
process.stdin.on("data", (b) => {
  buf += b.toString();
  while (buf) {
    if (buf.startsWith(E + "[200~")) {
      const e = buf.indexOf(E + "[201~");
      if (e < 0) return;
      const t = buf.slice(6, e);
      buf = buf.slice(e + 6);
      paste(t);
    } else if ((E + "[200~").startsWith(buf)) return;
    else { const c = buf[0]; buf = buf.slice(1); key(c); }
  }
});
'@ | Set-Content "$d\claude-code\cli.js"
New-Item -ItemType Directory -Force "$d\node_modules\@openai\codex", "$d\codex\sessions\2026\12\08" | Out-Null
Copy-Item "$d\claude-code\cli.js" "$d\node_modules\@openai\codex\cli.js"
# The same in a WSL shell (node from the PATH, or where fnm keeps it).
[IO.File]::WriteAllText("$d\wsl.sh", 'n=$(command -v node || ls ~/.local/share/fnm/node-versions/*/installation/bin/node 2>/dev/null | tail -1); exec "$n" "$(dirname "$0")/claude-code/cli.js" WSL s-wsl' + "`n")
$proj = "$d\claude\projects\" + ("$d\withpr" -replace '[^A-Za-z0-9]', '-')
New-Item -ItemType Directory -Force $proj | Out-Null
@(
  (@{ type = "user"; sessionId = "s77"; cwd = "$d\wt"; timestamp = "2026-12-08T10:00:00Z" } | ConvertTo-Json -Compress),
  '{"type":"ai-title","aiTitle":"Speed up the parser","sessionId":"s77"}',
  '{"type":"pr-link","sessionId":"s77","prNumber":77,"prUrl":"https://github.com/example/repo/pull/77","prRepository":"example/repo","timestamp":"2026-12-08T10:05:00Z"}',
  '{"type":"pr-link","sessionId":"s77","prNumber":78,"prUrl":"https://github.com/example/repo/pull/78","prRepository":"example/repo","timestamp":"2026-12-08T10:06:00Z"}',
  '{"type":"pr-link","sessionId":"s77","prNumber":78,"prUrl":"https://github.com/example/repo/pull/78","prRepository":"example/repo","timestamp":"2026-12-08T10:07:00Z"}',
  '{"type":"assistant","sessionId":"s77","message":{"content":[{"type":"text","text":"Same bug as https://github.com/example/repo/pull/90 and PR #91."}]}}',
  '{"type":"user","sessionId":"s77","message":{"role":"user","content":[{"type":"tool_result","tool_use_id":"t1","content":"3 https://github.com/example/repo/pull/96"}]}}'
) | Set-Content "$proj\s77.jsonl"
# A later session whose title no pane shows: a Claude pane with another title gets it.
@(
  '{"type":"ai-title","aiTitle":"Look at the cache","sessionId":"s95"}',
  '{"type":"assistant","sessionId":"s95","message":{"content":[{"type":"text","text":"See https://github.com/example/repo/pull/95"}]}}',
  # It created PR 42.
  '{"type":"assistant","sessionId":"s95","message":{"content":[{"type":"tool_use","id":"t42","name":"Bash","input":{"command":"git push -u origin HEAD && gh pr create --fill"}}]}}',
  '{"type":"user","sessionId":"s95","message":{"role":"user","content":[{"type":"tool_result","tool_use_id":"t42","content":"https://github.com/example/repo/pull/42"}]}}'
) | Set-Content "$proj\s95.jsonl"
# Another conversation in the same folder, on the same branch, that only came across PR 42: it looked at
# it and Claude Code linked it. AutoFix sent it PR 42's findings once.
@(
  (@{ type = "user"; sessionId = "s60"; cwd = "$d\withpr"; timestamp = "2026-12-08T10:00:00Z" } | ConvertTo-Json -Compress),
  '{"type":"ai-title","aiTitle":"Compare the speed","sessionId":"s60"}',
  '{"type":"assistant","sessionId":"s60","message":{"content":[{"type":"tool_use","id":"t60","name":"Bash","input":{"command":"gh pr view --json url -q .url"}}]}}',
  '{"type":"user","sessionId":"s60","message":{"role":"user","content":[{"type":"tool_result","tool_use_id":"t60","content":"https://github.com/example/repo/pull/42"}]}}',
  '{"type":"pr-link","sessionId":"s60","prNumber":42,"prUrl":"https://github.com/example/repo/pull/42","prRepository":"example/repo","timestamp":"2026-12-08T10:05:00Z"}'
) | Set-Content "$proj\s60.jsonl"
(Get-Item "$proj\s60.jsonl").LastWriteTime = (Get-Date).AddMinutes(-60)
(Get-Item "$proj\s77.jsonl").LastWriteTime = (Get-Date).AddMinutes(-30)
# Codex's: one that worked in the worktree lately and created PR 79, and one of the same folder used later.
function codexSession($id, $cwd, $work, $created, $said) {
  @(
    @{ type = "session_meta"; payload = @{ id = $id; cwd = $cwd; originator = "codex-tui"; source = "vscode" } },
    @{ type = "event_msg"; payload = @{ type = "item_completed"; item = @{ type = "UserMessage"; content = @(@{ type = "text"; text = "go" }) } } },
    @{ type = "event_msg"; payload = @{ type = "item_completed"; item = @{ type = "CommandExecution"; id = "c1"; command = @("pwsh", "-c", "gh pr create --fill"); aggregated_output = "https://github.com/example/repo/pull/$created"; exit_code = 0 } } },
    @{ type = "response_item"; payload = @{ type = "message"; role = "assistant"; content = @(@{ type = "output_text"; text = "Like https://github.com/example/repo/pull/$said" }) } },
    @{ type = "turn_context"; payload = @{ cwd = $work; model = "gpt-5.5" } }
  ) | ForEach-Object { '{"timestamp":"2026-12-08T10:00:00Z","type":"' + $_.type + '","payload":' + ($_.payload | typeFirst) + '}' } | Set-Content "$d\codex\sessions\2026\12\08\rollout-2026-12-08T10-00-00-$id.jsonl"
}
# As Codex writes them: "type" first in the payload and in its item.
filter typeFirst {
  $p = [ordered]@{}; foreach ($k in "type", "id", "role", "item") { if ($_.ContainsKey($k)) { $p[$k] = $_[$k] } }; foreach ($k in $_.Keys) { $p[$k] = $_[$k] }
  if ($p["item"]) { $i = [ordered]@{ type = $p["item"].type }; foreach ($k in $p["item"].Keys) { $i[$k] = $p["item"][$k] }; $p["item"] = $i }
  $p | ConvertTo-Json -Compress -Depth 8
}
codexSession "01a27000-0000-7000-8000-00000000c0de" "$d\withpr" "$d\wt" 79 93
(Get-Item "$d\codex\sessions\2026\12\08\*c0de.jsonl").LastWriteTime = (Get-Date).AddMinutes(-20)
codexSession "01a27000-0000-7000-8000-0000000000ff" "$d\withpr" "$d\withpr" 92 94
# Prints the bytes of each read, in hex, after Ctrl+C (raw mode: it arrives as a byte).
@'
process.stdin.setRawMode(true); process.stdin.resume();
const got = []; console.log("READY");
process.stdin.on("data", (b) => { got.push(b.toString("hex")); if (b.includes(3)) { console.log("KEYS:" + got.join(" ") + "END"); setTimeout(() => process.exit(0), 3000); } });
'@ | Set-Content "$d\keys.js"
$env:REX4W_GH = "$d\gh.cmd"
$env:REX4W_CLAUDE_DIR = "$d\claude"
$env:REX4W_CODEX_HOME = "$d\codex"
try {
  & "$PSScriptRoot\run-p.ps1" -Scenario pr-all -Exe $Exe -Wsl "" -TimeoutSec 570
} finally {
  Remove-Item Env:REX4W_GH, Env:REX4W_CLAUDE_DIR, Env:REX4W_CODEX_HOME -ErrorAction SilentlyContinue
  Remove-Item -Recurse -Force $d -ErrorAction SilentlyContinue
}
