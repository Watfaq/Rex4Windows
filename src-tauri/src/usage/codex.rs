//! Codex's official use of the ChatGPT plan's limits, for the usage meter. Codex writes what
//! OpenAI's servers tell it after each reply into its session files
//! (`~/.codex/sessions/YYYY/MM/DD/rollout-*.jsonl`, an `event_msg` of type `token_count` with
//! `rate_limits`), so the newest of those is read: nothing is estimated, nothing is installed.
//! The windows are as Codex reports them (Plus: 5 hours and a week; Free: one of 30 days; some
//! plans: only a week), never put together from readings of different plans. A reading names its
//! limit (`limit_id`): "codex" is the plan's main one, others are a model's own.
//! The same files say what each session used (`total_token_usage`), its folder and model.

use super::claude::Totals;
use super::pricing;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::{BTreeMap, HashMap};
use std::path::{Path, PathBuf};
use crate::agents::CODEX_TERMINAL;

/// One window of a plan's limit.
#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct Window {
    pub used_percent: f64,
    pub window_minutes: u64,
    /// When it resets, ms since the epoch (None when Codex didn't say).
    pub resets_at: Option<i64>,
}

/// The newest reading on a machine.
#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct Reading {
    /// When Codex wrote it, ms since the epoch.
    pub at: i64,
    pub plan: Option<String>,
    pub windows: Vec<Window>,
    /// Whether a limit is reached now ("primary", "secondary", …), as Codex says.
    pub reached: Option<String>,
    pub file: String,
    /// Which limit: "codex", or a model's own.
    pub limit: String,
    pub name: Option<String>,
}

/// One reply's tokens, or a session's so far (Codex counts cached input as input; here it isn't).
fn tokens(v: &Value) -> [u64; 4] {
    let n = |k: &str| v.get(k).and_then(Value::as_u64).unwrap_or(0);
    let (read, write) = (n("cached_input_tokens"), n("cache_write_input_tokens"));
    [n("input_tokens").saturating_sub(read + write), n("output_tokens"), read, write]
}

/// Tokens by the model that used them, whether at the long-context price, and whether today. The
/// files only have a session's running total, so each reply is the difference to the one before.
#[derive(Default)]
struct Used {
    by: BTreeMap<(String, bool, bool), ([u64; 4], u64)>,
    total: [u64; 4],
}
impl Used {
    fn reply(&mut self, model: &str, info: &Value, today: bool) {
        let t = tokens(&info["total_token_usage"]);
        // Less than before: counted anew from here.
        let was = if t.iter().sum::<u64>() < self.total.iter().sum() { [0; 4] } else { self.total };
        self.total = t;
        let d: [u64; 4] = std::array::from_fn(|i| t[i].saturating_sub(was[i]));
        if d != [0; 4] {
            let long = info["last_token_usage"]["input_tokens"].as_u64().unwrap_or(0) > pricing::OPENAI_LONG;
            self.add(model, long, today, d, 1);
        }
    }
    fn add(&mut self, model: &str, long: bool, today: bool, d: [u64; 4], replies: u64) {
        let e = self.by.entry((model.to_string(), long, today)).or_default();
        e.0.iter_mut().zip(d).for_each(|(a, b)| *a += b);
        e.1 += replies;
    }
    /// A line the remote script adds up itself: `@U model long today input output read write replies`.
    fn line(&mut self, l: &str) {
        let f: Vec<&str> = l.split('\t').collect();
        if let [_, model, long, today, n @ ..] = &f[..] {
            let n: Vec<u64> = n.iter().filter_map(|x| x.parse().ok()).collect();
            if let [i, o, r, w, replies] = n[..] {
                self.add(model, *long == "1", *today == "1", [i, o, r, w], replies);
            }
        }
    }
    fn totals(&self, only: impl Fn(&str, bool) -> bool) -> Totals {
        let mut t = Totals::default();
        for ((model, long, today), ([i, o, r, w], replies)) in &self.by {
            if only(model, *today) {
                t.plus(&Totals { input: *i, output: *o, cache_read: *r, cache_write: *w, cost: pricing::cost_openai(model, *i, *o, *r, *w, *long), messages: *replies });
            }
        }
        t
    }
}

#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct ModelUse {
    pub model: String,
    pub totals: Totals,
}

/// What one session used.
#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct Session {
    pub id: String,
    pub cwd: String,
    pub model: String,
    pub last: i64,
    /// Started in a terminal (`CODEX_TERMINAL`): it can be a pane's.
    pub interactive: bool,
    pub totals: Totals,
    pub today: Totals,
    /// By model (it can be changed in the middle of a session).
    pub models: Vec<ModelUse>,
}

/// Everything one machine knows.
#[derive(Serialize, Clone, Debug, Default, PartialEq)]
pub struct Host {
    /// The plan's main limit.
    pub main: Option<Reading>,
    /// Limits of single models, if the same plan has any.
    pub others: Vec<Reading>,
    /// The sessions of the last 8 days that used anything, the latest first.
    pub sessions: Vec<Session>,
}

/// What one session file says.
#[derive(Clone, Debug, Default)]
pub struct FileInfo {
    limits: Vec<Reading>,
    session: Option<Session>,
}
/// Per file: its size and the day it was read for, so an unchanged one isn't read again.
pub type Cache = HashMap<String, (u64, i64, FileInfo)>;

#[derive(Deserialize)]
struct Line {
    timestamp: Option<String>,
    payload: Option<Payload>,
}

#[derive(Deserialize)]
struct Payload {
    #[serde(rename = "type")]
    t: Option<String>,
    rate_limits: Option<Value>,
}

fn window(v: &Value, at: i64) -> Option<Window> {
    let used = v.get("used_percent")?.as_f64()?;
    let minutes = v.get("window_minutes").and_then(Value::as_u64).unwrap_or(0);
    // Newer Codex: resets_at (Unix seconds); older: resets_in_seconds from when it was written.
    let resets_at = v
        .get("resets_at")
        .and_then(Value::as_i64)
        .map(|s| s * 1000)
        .or_else(|| v.get("resets_in_seconds").and_then(Value::as_i64).map(|s| at + s * 1000));
    Some(Window { used_percent: used, window_minutes: minutes, resets_at })
}

/// A reading from one line of a session file, if it has one.
pub fn parse_line(line: &str, file: &str) -> Option<Reading> {
    if !line.contains("rate_limits") {
        return None;
    }
    let l: Line = serde_json::from_str(line.trim()).ok()?;
    let p = l.payload?;
    if p.t.as_deref() != Some("token_count") {
        return None;
    }
    let rl = p.rate_limits?;
    let at = super::claude::parse_ts(l.timestamp.as_deref()?)?;
    let windows: Vec<Window> = ["primary", "secondary"].iter().filter_map(|k| rl.get(*k).and_then(|w| window(w, at))).collect();
    if windows.is_empty() {
        return None;
    }
    let s = |k: &str| rl.get(k).and_then(Value::as_str).map(str::to_string);
    let limit = s("limit_id").unwrap_or_else(|| "codex".into());
    Some(Reading { at, plan: s("plan_type"), windows, reached: s("rate_limit_reached_type"), file: file.to_string(), limit, name: s("limit_name") })
}

/// What a session file's lines say. `day`: when today began (ms).
pub fn digest<'a>(lines: impl Iterator<Item = &'a str>, file: &str, day: i64) -> FileInfo {
    let mut out = FileInfo::default();
    let (mut meta, mut model) = (None::<Value>, String::new());
    let (mut used, mut last, mut terminal) = (Used::default(), 0i64, false);
    // Added up already, where the files are.
    let mut summed = false;
    for l in lines {
        // As such only at the top: inside a message or a tool's output the quotes are escaped.
        let has = |k: &str| l.contains(k);
        if l.starts_with("@U\t") {
            summed = true;
            used.line(l);
            continue;
        }
        if has(r#""type":"token_count""#) {
            if let Some(r) = parse_line(l, file) {
                match out.limits.iter_mut().find(|x| x.limit == r.limit) {
                    Some(x) if r.at >= x.at => *x = r,
                    Some(_) => {}
                    None => out.limits.push(r),
                }
            }
            let Ok(v) = serde_json::from_str::<Value>(l.trim()) else { continue };
            let Some(at) = v["timestamp"].as_str().and_then(super::claude::parse_ts) else { continue };
            let info = &v["payload"]["info"];
            if info["total_token_usage"].is_object() {
                if !summed {
                    used.reply(&model, info, at >= day);
                }
                last = last.max(at);
            }
        } else if has(r#""type":"turn_context""#) {
            if let Some(m) = serde_json::from_str::<Value>(l.trim()).ok().and_then(|v| v["payload"]["model"].as_str().map(str::to_string)) {
                model = m;
            }
        } else if meta.is_none() && has(r#""type":"session_meta""#) {
            terminal = CODEX_TERMINAL.hit(l);
            meta = serde_json::from_str::<Value>(l.trim()).ok().map(|mut v| v["payload"].take());
        }
    }
    if let Some(m) = meta.filter(|_| last > 0)
        && let (Some(id), Some(cwd)) = (m["id"].as_str(), m["cwd"].as_str())
    {
        let mut names: Vec<&String> = used.by.keys().map(|k| &k.0).collect();
        names.dedup();
        let models = names.into_iter().map(|n| ModelUse { model: n.clone(), totals: used.totals(|m, _| m == n) }).collect();
        out.session = Some(Session { id: id.into(), cwd: cwd.into(), model, last, interactive: terminal, totals: used.totals(|_, _| true), today: used.totals(|_, today| today), models });
    }
    out
}

/// One machine's files together.
pub fn merge<'a>(files: impl Iterator<Item = &'a FileInfo>, now: i64) -> Host {
    let mut h = Host::default();
    let mut by: HashMap<&str, &Reading> = HashMap::new();
    for f in files {
        for r in &f.limits {
            let e = by.entry(&r.limit).or_insert(r);
            if r.at > e.at {
                *e = r;
            }
        }
        h.sessions.extend(f.session.clone());
    }
    h.main = by.get("codex").map(|r| (*r).clone());
    // A model's own limit, of the plan there is now and not over.
    h.others = by
        .into_values()
        .filter(|r| r.limit != "codex" && h.main.as_ref().is_none_or(|m| m.plan == r.plan) && r.windows.iter().any(|w| w.resets_at.is_none_or(|t| t > now)))
        .cloned()
        .collect();
    h.others.sort_by(|a, b| a.limit.cmp(&b.limit));
    h.sessions.sort_by_key(|s| std::cmp::Reverse(s.last));
    h
}

/// How many of the newest session files are looked at.
pub const FILES: usize = 60;

/// For an ssh or WSL machine: the newest session files of the last 8 days, each as
/// `@@F <size> <path>` and then what `digest` needs: its first line, the tokens added up as `Used`
/// does (`@U`), the last turn's model, the last token count and the last one with each limit. Files `known`
/// already has at that size are only named (`@@K <path>`).
pub fn remote_script(known: &Cache, day: i64) -> String {
    let have: String = known.iter().filter(|(_, v)| v.1 == day).map(|(p, v)| format!("{} {p}\n", v.0)).collect();
    format!(
        r#"d="${{CODEX_HOME:-$HOME/.codex}}/sessions"
K={known}
N='
'
[ -d "$d" ] && find "$d" -type f -name 'rollout-*.jsonl' -mtime -8 2>/dev/null | while IFS= read -r f; do printf '%s %s\n' "$(date -r "$f" +%s 2>/dev/null || stat -c %Y "$f" 2>/dev/null || echo 0)" "$f"; done | sort -rn | head -n {FILES} | while read -r t f; do
  s=$(wc -c < "$f" | tr -d ' ')
  case "$N$K" in *"$N$s $f$N"*) printf '@@K %s\n' "$f"; continue;; esac
  printf '@@F %s %s\n' "$s" "$f"
  LC_ALL=C grep -aE '"type":"(session_meta|turn_context|token_count)"' "$f" | LC_ALL=C awk -v D={day} '
    function num(s, k) {{ return match(s, "\"" k "\":[0-9]+") ? substr(s, RSTART + length(k) + 3, RLENGTH - length(k) - 3) + 0 : 0 }}
    function part(k) {{ return match($0, "\"" k "\":[{{][^}}]*") ? substr($0, RSTART, RLENGTH) : "" }}
    /"type":"token_count"/ {{
      if (/"total_token_usage":[{{]/) {{
        l = $0; s = part("total_token_usage")
        t[3] = num(s, "cached_input_tokens"); t[4] = num(s, "cache_write_input_tokens"); t[2] = num(s, "output_tokens")
        t[1] = num(s, "input_tokens") - t[3] - t[4]; if (t[1] < 0) t[1] = 0
        n = t[1] + t[2] + t[3] + t[4]; if (n < sum) for (i = 1; i <= 4; i++) p[i] = 0
        match($0, /"timestamp":"[^"]*"/); ts = substr($0, RSTART + 13, 19)
        k = model "\t" (num(part("last_token_usage"), "input_tokens") > {long} ? 1 : 0) "\t" (ts < D ? 0 : 1)
        any = 0
        for (i = 1; i <= 4; i++) {{ d = t[i] - p[i]; if (d < 0) d = 0; if (d) {{ any = 1; u[k, i] += d }} p[i] = t[i] }}
        if (any) c5[k]++
        sum = n
      }}
      if (/"(primary|secondary)":[{{]/) {{ k = match($0, /"limit_id":"[^"]*"/) ? substr($0, RSTART, RLENGTH) : "codex"; r[k] = $0 }}
      next
    }}
    /"type":"turn_context"/ {{ c = $0; if (match($0, /"model":"[^"]*"/)) model = substr($0, RSTART + 9, RLENGTH - 10); next }}
    !m {{ m = 1; print }}
    END {{
      for (k in c5) printf "@U\t%s\t%.0f\t%.0f\t%.0f\t%.0f\t%d\n", k, u[k, 1], u[k, 2], u[k, 3], u[k, 4], c5[k]
      if (c) print c; for (k in r) print r[k]; if (l) print l
    }}'
done"#,
        known = super::remote::quote(&have),
        day = super::remote::quote(&iso(day)),
        long = pricing::OPENAI_LONG,
    )
}

/// `2026-12-16T05:00:00`, UTC, to compare with a line's timestamp.
fn iso(ms: i64) -> String {
    let (days, s) = (ms.div_euclid(86_400_000), ms.rem_euclid(86_400_000) / 1000);
    // Days since the epoch → civil date (Howard Hinnant's algorithm).
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = yoe + era * 400 + i64::from(m <= 2);
    format!("{y:04}-{m:02}-{:02}T{:02}:{:02}:{:02}", doy - (153 * mp + 2) / 5 + 1, s / 3600, s / 60 % 60, s % 60)
}

/// The script's output; `cache` then has just the files there are.
pub fn parse_remote(text: &str, cache: &mut Cache, day: i64, now: i64) -> Host {
    let mut new = Cache::new();
    let mut lines = text.lines().peekable();
    while let Some(l) = lines.next() {
        if let Some(f) = l.strip_prefix("@@K ") {
            if let Some(x) = cache.remove(f) {
                new.insert(f.to_string(), x);
            }
        } else if let Some((size, f)) = l.strip_prefix("@@F ").and_then(|x| x.split_once(' ')) {
            let mut own = Vec::new();
            while let Some(x) = lines.next_if(|x| !x.starts_with("@@")) {
                own.push(x);
            }
            new.insert(f.to_string(), (size.parse().unwrap_or(0), day, digest(own.into_iter(), f, day)));
        }
    }
    *cache = new;
    merge(cache.values().map(|x| &x.2), now)
}

/// This PC's Codex folder.
pub fn local_home() -> Option<PathBuf> {
    if let Some(h) = std::env::var_os("REX4W_CODEX_HOME") {
        return Some(PathBuf::from(h));
    }
    if super::autotest() {
        return None;
    }
    if let Some(h) = std::env::var_os("CODEX_HOME") {
        return Some(PathBuf::from(h));
    }
    let home = std::env::var_os("USERPROFILE").or_else(|| std::env::var_os("HOME"))?;
    Some(PathBuf::from(home).join(".codex"))
}

pub(crate) fn walk(dir: &Path, out: &mut Vec<(PathBuf, i64)>, depth: u32, since: i64) {
    let Ok(rd) = std::fs::read_dir(dir) else { return };
    for e in rd.flatten() {
        let Ok(ft) = e.file_type() else { continue };
        let p = e.path();
        if ft.is_dir() {
            if depth < 4 {
                walk(&p, out, depth + 1, since);
            }
        } else if ft.is_file() && p.file_name().and_then(|n| n.to_str()).is_some_and(|n| n.starts_with("rollout-") && n.ends_with(".jsonl")) {
            let mtime = e.metadata().ok().and_then(|m| m.modified().ok()).and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok()).map(|d| d.as_millis() as i64).unwrap_or(0);
            if mtime >= since {
                out.push((p, mtime));
            }
        }
    }
}

pub fn read_local(home: &Path, cache: &mut Cache, day: i64, now: i64) -> Host {
    use std::io::{BufRead, BufReader};
    let mut files = Vec::new();
    walk(&home.join("sessions"), &mut files, 0, now - 8 * 86_400_000);
    files.sort_by_key(|f| std::cmp::Reverse(f.1));
    let mut new = Cache::new();
    for (p, _) in files.into_iter().take(FILES) {
        let name = p.display().to_string();
        let Ok(f) = std::fs::File::open(&p) else { continue };
        let size = f.metadata().map(|m| m.len()).unwrap_or(0);
        if let Some(x) = cache.remove(&name).filter(|x| x.0 == size && x.1 == day) {
            new.insert(name, x);
            continue;
        }
        let mut own = Vec::new();
        for l in BufReader::new(f).split(b'\n').map_while(Result::ok) {
            if [&br#""type":"token_count""#[..], br#""type":"turn_context""#, br#""type":"session_meta""#].iter().any(|k| memchr::memmem::find(&l, k).is_some()) {
                own.push(String::from_utf8_lossy(&l).into_owned());
            }
        }
        let info = digest(own.iter().map(String::as_str), &name, day);
        new.insert(name, (size, day, info));
    }
    *cache = new;
    merge(cache.values().map(|x| &x.2), now)
}

#[cfg(test)]
mod tests {
    use super::*;

    const PLUS: &str = r#"{"timestamp":"2026-12-16T03:09:43.120Z","type":"event_msg","payload":{"type":"token_count","info":null,"rate_limits":{"limit_id":"codex","limit_name":null,"primary":{"used_percent":78.0,"window_minutes":300,"resets_at":1797404892},"secondary":{"used_percent":15.0,"window_minutes":10080,"resets_at":1797939169},"credits":{"has_credits":false,"unlimited":false,"balance":"0"},"individual_limit":null,"spend_control_reached":null,"plan_type":"plus","rate_limit_reached_type":null}}}"#;
    const FREE: &str = r#"{"timestamp":"2026-12-07T05:52:47.000Z","type":"event_msg","payload":{"type":"token_count","rate_limits":{"limit_id":"codex","primary":{"used_percent":5.0,"window_minutes":43200,"resets_at":1798877578},"secondary":null,"plan_type":"free","rate_limit_reached_type":null}}}"#;
    const OLD: &str = r#"{"timestamp":"2025-09-01T10:00:00Z","type":"event_msg","payload":{"type":"token_count","rate_limits":{"primary":{"used_percent":12.5,"window_minutes":300,"resets_in_seconds":600}}}}"#;

    #[test]
    fn plus() {
        let r = parse_line(PLUS, "a").unwrap();
        assert_eq!(r.plan.as_deref(), Some("plus"));
        assert_eq!(r.windows.len(), 2);
        assert_eq!(r.windows[0], Window { used_percent: 78.0, window_minutes: 300, resets_at: Some(1797404892000) });
        assert_eq!(r.windows[1].window_minutes, 10080);
    }

    #[test]
    fn free_and_old() {
        let r = parse_line(FREE, "a").unwrap();
        assert_eq!(r.windows.len(), 1);
        assert_eq!(r.windows[0].window_minutes, 43200);
        let o = parse_line(OLD, "a").unwrap();
        assert_eq!(o.windows[0].resets_at, Some(o.at + 600_000));
    }

    // In the form Codex writes them, with the plan changing in the middle of a session.
    const FULL: &str = r#"{"timestamp":"2026-12-16T03:42:58.120Z","type":"event_msg","payload":{"type":"token_count","info":{"total_token_usage":{"input_tokens":1000,"cached_input_tokens":900,"cache_write_input_tokens":0,"output_tokens":50,"reasoning_output_tokens":10,"total_tokens":1050}},"rate_limits":{"limit_id":"codex","limit_name":null,"primary":{"used_percent":100.0,"window_minutes":300,"resets_at":1797404892},"secondary":{"used_percent":18.0,"window_minutes":10080,"resets_at":1797939169},"plan_type":"plus","rate_limit_reached_type":null}}}"#;
    const PREMIUM: &str = r#"{"timestamp":"2026-12-16T03:42:58.834Z","type":"event_msg","payload":{"type":"token_count","info":null,"rate_limits":{"limit_id":"premium","limit_name":null,"primary":null,"secondary":null,"plan_type":"plus","rate_limit_reached_type":null}}}"#;
    const WEEKLY: &str = r#"{"timestamp":"2026-12-16T04:22:43.000Z","type":"event_msg","payload":{"type":"token_count","info":{"total_token_usage":{"input_tokens":5000,"cached_input_tokens":4600,"cache_write_input_tokens":0,"output_tokens":80,"reasoning_output_tokens":10,"total_tokens":5080}},"rate_limits":{"limit_id":"codex","limit_name":null,"primary":{"used_percent":0.0,"window_minutes":10080,"resets_at":1797998731},"secondary":null,"plan_type":"pro","rate_limit_reached_type":null}}}"#;
    const MODEL: &str = r#"{"timestamp":"2026-12-16T04:23:00.000Z","type":"event_msg","payload":{"type":"token_count","info":null,"rate_limits":{"limit_id":"codex_other","limit_name":"Some Model","primary":{"used_percent":7.0,"window_minutes":300,"resets_at":1797998731},"secondary":null,"plan_type":"pro","rate_limit_reached_type":null}}}"#;
    const META: &str = r#"{"timestamp":"2026-12-15T10:33:52.000Z","type":"session_meta","payload":{"id":"s1","cwd":"/h/p","originator":"codex-tui","source":"vscode"}}"#;
    const TURN: &str = r#"{"timestamp":"2026-12-15T10:34:00.000Z","type":"turn_context","payload":{"cwd":"/h/p","model":"gpt-x"}}"#;
    /// 2026-12-16 04:00 UTC: between FULL and WEEKLY.
    const DAY: i64 = 1_797_393_600_000;
    const NOW: i64 = DAY + 30 * 60_000;

    fn one(lines: &[&str]) -> Host {
        merge([digest(lines.iter().copied(), "f", DAY)].iter(), NOW)
    }

    #[test]
    fn both_windows_survive_an_empty_other_limit() {
        let m = one(&[FULL, PREMIUM]).main.unwrap();
        assert_eq!(m.windows.iter().map(|w| w.window_minutes).collect::<Vec<_>>(), [300, 10080]);
        assert_eq!(m.windows[0].used_percent, 100.0);
    }

    #[test]
    fn a_new_plan_without_five_hours_is_not_given_the_old_ones() {
        let h = one(&[META, TURN, FULL, PREMIUM, WEEKLY, MODEL]);
        let m = h.main.unwrap();
        assert_eq!((m.plan.as_deref(), m.windows.len(), m.windows[0].window_minutes), (Some("pro"), 1, 10080));
        assert_eq!(h.others.len(), 1);
        assert_eq!(h.others[0].name.as_deref(), Some("Some Model"));
        // Another plan's model limit isn't shown.
        assert!(one(&[PLUS, MODEL]).others.is_empty());
    }

    #[test]
    fn session_tokens() {
        assert_eq!(super::super::claude::parse_ts("2026-12-16T04:00:00Z"), Some(DAY));
        assert_eq!(iso(DAY + 61_000), "2026-12-16T04:01:01");
        assert_eq!(iso(1_709_164_800_000), "2024-02-29T00:00:00");
        let s = one(&[META, TURN, FULL, WEEKLY]).sessions.remove(0);
        assert_eq!((s.id.as_str(), s.cwd.as_str(), s.model.as_str(), s.interactive), ("s1", "/h/p", "gpt-x", true));
        assert_eq!(s.totals, Totals { input: 400, output: 80, cache_read: 4600, cache_write: 0, cost: 0.0, messages: 2 });
        assert_eq!(s.today, Totals { input: 300, output: 30, cache_read: 3700, cache_write: 0, cost: 0.0, messages: 1 });
        let exec = META.replace("codex-tui", "codex_exec").replace("vscode", "exec");
        assert!(!one(&[&exec, FULL]).sessions[0].interactive);
    }

    /// Two models in one session, a long request, the same count written twice; FULL and WEEKLY are
    /// 1000 and 5000 tokens in, before and after DAY.
    fn priced() -> String {
        let long = WEEKLY.replace("\"input_tokens\":5000,\"cached_input_tokens\":4600", "\"input_tokens\":305000,\"cached_input_tokens\":4600").replace("}},\"rate_limits\"", "},\"last_token_usage\":{\"input_tokens\":300000,\"output_tokens\":0}},\"rate_limits\"");
        let turn = |m: &str| TURN.replace("gpt-x", m);
        [META, &turn("gpt-6.3-astra"), FULL, FULL, &turn("gpt-6-luna"), WEEKLY, &turn("gpt-6.3-astra"), &long].join("\n")
    }

    #[test]
    fn cost() {
        let s = one(&priced().lines().collect::<Vec<_>>()).sessions.remove(0);
        // astra: 100 in, 900 cached, 50 out; then 300000 in at twice the price. luna: 300 in, 3700 cached, 30 out.
        let (astra, luna) = ((100.0 * 8.0 + 900.0 * 0.4 + 50.0 * 40.0 + 300_000.0 * 16.0) / 1e6, (300.0 * 0.1 + 3700.0 * 0.01 + 30.0 * 0.5) / 1e6);
        let cost = |n: &str| s.models.iter().find(|m| m.model == n).unwrap().totals.cost;
        assert!((cost("gpt-6.3-astra") - astra).abs() < 1e-9 && (cost("gpt-6-luna") - luna).abs() < 1e-9, "{s:?}");
        assert!((s.totals.cost - astra - luna).abs() < 1e-9);
        assert!((s.today.cost - 300_000.0 * 16.0 / 1e6 - luna).abs() < 1e-9);
        assert_eq!((s.totals.messages, s.model.as_str()), (3, "gpt-6.3-astra"));
    }

    #[test]
    fn remote_and_cache() {
        assert!(parse_line(r#"{"timestamp":"2026-12-16T03:09:43Z","type":"response_item","payload":{"type":"message"}}"#, "a").is_none());
        let mut c = Cache::new();
        let h = parse_remote(&format!("@@F 10 /h/old file.jsonl\n{FREE}\n@@F 20 /h/new.jsonl\n{META}\n{PLUS}\nnot json\n"), &mut c, DAY, NOW);
        assert_eq!(h.main.as_ref().unwrap().file, "/h/new.jsonl");
        assert!(remote_script(&c, DAY).contains("10 /h/old file.jsonl\n"));
        assert!(!remote_script(&c, DAY + 1).contains("old file"));
        assert_eq!(parse_remote("@@K /h/old file.jsonl\n@@K /h/new.jsonl\n", &mut c, DAY, NOW), h);
        assert_eq!(parse_remote("", &mut c, DAY, NOW), Host::default());
        assert!(c.is_empty());
    }

    /// The script itself, where there is an sh: the same as reading the files here.
    #[test]
    fn script_agrees_with_local() {
        let sh = "C:\\Program Files\\Git\\bin\\sh.exe";
        let d = std::env::temp_dir().join(format!("r4w-codex-{}", std::process::id()));
        let s = d.join("sessions/2026/12/16");
        std::fs::create_dir_all(&s).unwrap();
        std::fs::write(s.join("rollout-a.jsonl"), format!("{META}\n{TURN}\n{FULL}\n{PREMIUM}\n{WEEKLY}\n{MODEL}\n")).unwrap();
        std::fs::write(s.join("rollout-b.jsonl"), priced().replace("\"s1\"", "\"s2\"").replace("22:43", "20:43")).unwrap();
        std::fs::write(s.join("notes.txt"), PLUS).unwrap();
        let strip = |mut h: Host| {
            h.main.iter_mut().chain(h.others.iter_mut()).for_each(|r| r.file.clear());
            h
        };
        let mut c = Cache::new();
        let local = strip(read_local(&d, &mut c, DAY, NOW));
        assert_eq!(local, strip(read_local(&d, &mut c, DAY, NOW)));
        assert_eq!((local.sessions.len(), local.others.len()), (2, 1));
        if Path::new(sh).exists() {
            let mut rc = Cache::new();
            for again in [false, true] {
                let out = std::process::Command::new(sh).env("CODEX_HOME", &d).args(["-c", &remote_script(&rc, DAY)]).output().unwrap();
                let text = String::from_utf8_lossy(&out.stdout).into_owned();
                assert_eq!(text.starts_with("@@K"), again, "{text} {}", String::from_utf8_lossy(&out.stderr));
                assert_eq!(strip(parse_remote(&text, &mut rc, DAY, NOW)), local);
            }
        }
        std::fs::remove_dir_all(&d).ok();
    }
}
