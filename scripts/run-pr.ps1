# Pull requests in the right panel and the key bar (src/lib/autotestPR.ts):
# two temp git repositories under %TEMP%\rex4w-test-pr (one whose branch "has"
# a PR, one without); a stand-in gh (REX4W_GH) that prints what gh would and
# keeps what was done (comments, reviews, re-runs, merges) in a state file, so
# nothing reaches GitHub; a stand-in Claude Code (a script under a claude-code
# folder that sets its title) with a session record that links PRs #77 and #78
# (REX4W_CLAUDE_DIR); and a script that prints the bytes it reads. Both
# overrides are honoured only in self-tests. Removed afterwards.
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
    : { __typename: "CheckRun", name: "test", workflowName: "CI", status: "COMPLETED", conclusion: "FAILURE", detailsUrl: "https://github.com/example/repo/actions/runs/555/job/2" },
  { __typename: "StatusContext", context: "lint", state: "PENDING", targetUrl: "https://ci.example/lint" },
];
function pr(n, url) {
  if (n === 42) return {
    number: 42, title: "Fix the login bug", url, state: st.merged ? "MERGED" : st.closed ? "CLOSED" : "OPEN", isDraft: !!st.draft,
    reviewDecision: st.reviews.some((r) => r.state === "APPROVED") ? "APPROVED" : "REVIEW_REQUIRED",
    headRefName: "feature/login", baseRefName: "main", author: { login: "octo" },
    body: "Fixes the login bug.\n\n## What changed\n\n- greets **rex**\n- calls `login()`\n\n" + Array.from({ length: 30 }, (_, i) => `Line ${i + 1} of the description.`).join("\n\n") + (st.merged ? `\n\nmerged with ${st.merged}` : ""),
    updatedAt: "2026-12-09T08:00:00Z", createdAt: "2026-12-07T08:00:00Z",
    statusCheckRollup: checks42(), additions: 3, deletions: 1, changedFiles: 2,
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
if (a[0] === "pr" && a[1] === "comment") { st.comments.push({ author: { login: "me" }, body: flag("--body"), createdAt: now() }); save(); console.log(a[2] + "#issuecomment-1"); process.exit(0); }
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
# Stand-in Claude Code: sets the session's title as the terminal title, as Claude Code does.
New-Item -ItemType Directory -Force "$d\claude-code" | Out-Null
# It takes bracketed pastes (as Claude Code does) and prints what it is sent; Ctrl+C ends it.
@'
process.stdout.write("\x1b]0;" + (process.argv[2] || "✳ Speed up the parser") + "\x07\x1b[?2004h");
if (process.stdin.isTTY) process.stdin.setRawMode(true);
process.stdin.resume();
process.stdin.on("data", (b) => { if (b.length === 1 && b[0] === 3) process.exit(0); console.log("GOT " + JSON.stringify(b.toString())); });
'@ | Set-Content "$d\claude-code\cli.js"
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
  '{"type":"assistant","sessionId":"s95","message":{"content":[{"type":"text","text":"See https://github.com/example/repo/pull/95"}]}}'
) | Set-Content "$proj\s95.jsonl"
(Get-Item "$proj\s77.jsonl").LastWriteTime = (Get-Date).AddMinutes(-30)
# Prints the bytes of each read, in hex, after Ctrl+C (raw mode: it arrives as a byte).
@'
process.stdin.setRawMode(true); process.stdin.resume();
const got = []; console.log("READY");
process.stdin.on("data", (b) => { got.push(b.toString("hex")); if (b.includes(3)) { console.log("KEYS:" + got.join(" ") + "END"); setTimeout(() => process.exit(0), 3000); } });
'@ | Set-Content "$d\keys.js"
$env:REX4W_GH = "$d\gh.cmd"
$env:REX4W_CLAUDE_DIR = "$d\claude"
try {
  & "$PSScriptRoot\run-p.ps1" -Scenario pr-all -Exe $Exe -Wsl "" -TimeoutSec 240
} finally {
  Remove-Item Env:REX4W_GH, Env:REX4W_CLAUDE_DIR -ErrorAction SilentlyContinue
  Remove-Item -Recurse -Force $d -ErrorAction SilentlyContinue
}
