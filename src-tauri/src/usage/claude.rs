//! Claude Code usage from its local transcripts (`<config>/projects/**/*.jsonl`,
//! one JSON object per line). Assistant lines carry `message.usage`,
//! `message.model`, `message.id`, `requestId`, `timestamp`, `sessionId` and
//! `cwd`. Claude Code writes one line per content block of a response, each
//! with the same usage, so lines are counted once per message id + request id
//! (as ccusage does).
//!
//! Files are read incrementally: each keeps the byte offset read so far and an
//! unfinished last line; only appended bytes are read on the next scan.
//!
//! Quota windows: Claude Code doesn't store its limits. When a limit is hit it
//! writes a synthetic assistant message such as "Claude AI usage limit
//! reached|1754557200" (reset as a Unix time) or "5-hour limit reached ∙
//! resets 3pm"; those are returned as `limits` (exact). Otherwise the windows
//! are estimated like ccusage's blocks: a 5-hour window starts at the hour of
//! the first message after the previous window ended and resets 5 hours later;
//! the weekly window likewise with 7 days.
//!
//! The quota belongs to the Claude account, not to a machine: `account_summary`
//! merges the records of every host signed in to the same account (from
//! `oauthAccount.accountUuid` in Claude Code's `.claude.json`; no credentials
//! are read) and computes the windows from that one timeline.

use super::pricing;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;

pub const HOUR: i64 = 3_600_000;
pub const DAY: i64 = 24 * HOUR;
pub const FIVE_H: i64 = 5 * HOUR;
pub const WEEK: i64 = 7 * DAY;
/// How far back records are kept (two weekly windows plus a margin).
pub const HORIZON: i64 = 16 * DAY;

#[derive(Default, Clone, Copy, Serialize, Debug, PartialEq)]
pub struct Totals {
    pub input: u64,
    pub output: u64,
    pub cache_read: u64,
    pub cache_write: u64,
    pub cost: f64,
    pub messages: u64,
}

impl Totals {
    fn add(&mut self, r: &Rec) {
        self.input += r.input;
        self.output += r.output;
        self.cache_read += r.cache_read;
        self.cache_write += r.cache_write;
        self.cost += r.cost;
        self.messages += 1;
    }
    pub fn plus(&mut self, o: &Totals) {
        self.input += o.input;
        self.output += o.output;
        self.cache_read += o.cache_read;
        self.cache_write += o.cache_write;
        self.cost += o.cost;
        self.messages += o.messages;
    }
}

#[derive(Clone, Debug)]
struct Rec {
    /// Message id + request id, to count a reply once across hosts too.
    key: Option<Box<str>>,
    ts: i64,
    session: u32,
    model: u16,
    input: u64,
    output: u64,
    cache_read: u64,
    cache_write: u64,
    cost: f64,
}

#[derive(Clone, Serialize, Debug)]
pub struct Limit {
    /// When the message was written (ms).
    pub ts: i64,
    pub text: String,
    /// `5h`, `weekly`, `weekly-opus`, `weekly-sonnet`, or `limit` when the text doesn't say.
    pub kind: String,
    /// Reset time when the message carries it as a Unix time (ms). Otherwise
    /// the UI reads `text` ("resets 3pm", "resets Oct 9, 5pm").
    pub reset_ms: Option<i64>,
    pub session: String,
}

#[derive(Default)]
pub struct FileState {
    pub offset: u64,
    pub partial: Vec<u8>,
    pub size: u64,
}

struct Sess {
    id: String,
    cwd: String,
    file: String,
    first: i64,
    last: i64,
    model: u16,
    /// The pull request Claude Code linked to the session (its `pr-link` records), the latest.
    pr: Option<(u64, String)>,
}

#[derive(Deserialize)]
struct PrLink {
    #[serde(rename = "sessionId")]
    session_id: Option<String>,
    #[serde(rename = "prNumber")]
    pr_number: Option<u64>,
    #[serde(rename = "prUrl")]
    pr_url: Option<String>,
    timestamp: Option<String>,
}

/// The Claude account a host's Claude Code is signed in to.
#[derive(Clone, Serialize, Debug, Default, PartialEq)]
pub struct Account {
    pub uuid: String,
    pub email: String,
}

#[derive(Default)]
pub struct Store {
    pub account: Option<Account>,
    pub files: HashMap<String, FileState>,
    recs: Vec<Rec>,
    /// Message id + request id → time, to count each reply once.
    seen: HashMap<String, i64>,
    sessions: Vec<Sess>,
    sess_idx: HashMap<String, u32>,
    models: Vec<String>,
    model_idx: HashMap<String, u16>,
    limits: Vec<Limit>,
    /// Bytes read from transcripts since the store was made (tests check that
    /// an append reads only the appended bytes).
    pub bytes_read: u64,
    pub lines: u64,
    pub scans: u64,
    /// Bytes not read yet (a first read takes several scans).
    pub behind: u64,
    /// The account's use as Claude Code itself was told (rex4w-usage.json).
    pub official: Option<Official>,
    pub error: Option<String>,
    pub root: String,
}

/// One quota window, from Claude Code's status line input.
#[derive(Deserialize, Serialize, Clone, Debug, PartialEq)]
pub struct OfficialWindow {
    pub used_percentage: f64,
    /// Unix seconds, both.
    pub resets_at: i64,
    pub at: i64,
}

/// What scripts/claude-statusline/rex4w-statusline.sh keeps in `rex4w-usage.json`.
#[derive(Deserialize, Serialize, Clone, Debug, PartialEq)]
pub struct Official {
    #[serde(default)]
    pub host: String,
    pub five_hour: Option<OfficialWindow>,
    pub seven_day: Option<OfficialWindow>,
}

pub fn parse_official(text: &str) -> Option<Official> {
    serde_json::from_str::<Official>(text.trim()).ok().filter(|o| o.five_hour.is_some() || o.seven_day.is_some())
}

// ---------------------------------------------------------------- parsing

#[derive(Deserialize)]
struct Line {
    #[serde(rename = "type")]
    t: Option<String>,
    timestamp: Option<String>,
    #[serde(rename = "sessionId")]
    session_id: Option<String>,
    cwd: Option<String>,
    #[serde(rename = "requestId")]
    request_id: Option<String>,
    #[serde(rename = "isApiErrorMessage")]
    api_error: Option<bool>,
    message: Option<Msg>,
}

#[derive(Deserialize)]
struct Msg {
    id: Option<String>,
    model: Option<String>,
    usage: Option<Usage>,
    content: Option<serde_json::Value>,
}

#[derive(Deserialize, Default)]
struct Usage {
    input_tokens: Option<u64>,
    output_tokens: Option<u64>,
    cache_creation_input_tokens: Option<u64>,
    cache_read_input_tokens: Option<u64>,
    cache_creation: Option<CacheCreation>,
}

#[derive(Deserialize, Default)]
struct CacheCreation {
    ephemeral_5m_input_tokens: Option<u64>,
    ephemeral_1h_input_tokens: Option<u64>,
}

fn days_from_civil(y: i64, m: i64, d: i64) -> i64 {
    let y = if m <= 2 { y - 1 } else { y };
    let era = if y >= 0 { y } else { y - 399 } / 400;
    let yoe = y - era * 400;
    let doy = (153 * (if m > 2 { m - 3 } else { m + 9 }) + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146097 + doe - 719468
}

/// RFC 3339 ("2026-12-07T10:11:12.345Z", "+02:00" offsets) as ms since the epoch.
pub fn parse_ts(s: &str) -> Option<i64> {
    let b = s.as_bytes();
    if b.len() < 19 {
        return None;
    }
    let num = |a: usize, n: usize| -> Option<i64> { std::str::from_utf8(&b[a..a + n]).ok()?.parse().ok() };
    let (y, mo, d, h, mi, se) = (num(0, 4)?, num(5, 2)?, num(8, 2)?, num(11, 2)?, num(14, 2)?, num(17, 2)?);
    let mut i = 19;
    let mut ms = 0i64;
    if i < b.len() && b[i] == b'.' {
        i += 1;
        let mut scale = 100;
        while i < b.len() && b[i].is_ascii_digit() {
            ms += (b[i] - b'0') as i64 * scale;
            scale /= 10;
            i += 1;
        }
    }
    let mut off = 0i64;
    if i < b.len() && (b[i] == b'+' || b[i] == b'-') && b.len() >= i + 6 {
        let sign = if b[i] == b'+' { 1 } else { -1 };
        off = sign * (num(i + 1, 2)? * 60 + num(i + 4, 2)?) * 60_000;
    }
    Some(((days_from_civil(y, mo, d) * 24 + h) * 60 + mi) * 60_000 + se * 1000 + ms - off)
}

fn content_text(v: &serde_json::Value) -> String {
    match v {
        serde_json::Value::String(s) => s.clone(),
        serde_json::Value::Array(a) => a
            .iter()
            .filter_map(|b| b.get("text").and_then(|t| t.as_str()))
            .collect::<Vec<_>>()
            .join(" "),
        _ => String::new(),
    }
}

/// A limit message: its kind and, if it carries one, the reset as a Unix time.
pub fn parse_limit(text: &str) -> Option<(String, Option<i64>)> {
    let low = text.to_lowercase();
    if !low.contains("limit") || !(low.contains("reached") || low.contains("hit your") || low.contains("resets")) {
        return None;
    }
    let kind = if low.contains("weekly") || low.contains("week") {
        if low.contains("opus") {
            "weekly-opus"
        } else if low.contains("sonnet") {
            "weekly-sonnet"
        } else {
            "weekly"
        }
    } else if low.contains("5-hour") || low.contains("5 hour") || low.contains("session limit") || low.contains("usage limit") || low.contains("hit your limit") {
        "5h"
    } else {
        "limit"
    };
    let reset = text.split('|').nth(1).and_then(|t| {
        let digits: String = t.trim().chars().take_while(|c| c.is_ascii_digit()).collect();
        (digits.len() >= 9).then(|| digits.parse::<i64>().ok().map(|s| s * 1000)).flatten()
    });
    Some((kind.to_string(), reset))
}

impl Store {
    fn intern_model(&mut self, m: &str) -> u16 {
        if let Some(&i) = self.model_idx.get(m) {
            return i;
        }
        let i = self.models.len() as u16;
        self.models.push(m.to_string());
        self.model_idx.insert(m.to_string(), i);
        i
    }

    fn session(&mut self, id: &str, cwd: Option<&str>, file: &str, ts: i64) -> u32 {
        let i = match self.sess_idx.get(id) {
            Some(&i) => i,
            None => {
                let i = self.sessions.len() as u32;
                self.sessions.push(Sess { id: id.to_string(), cwd: String::new(), file: file.to_string(), first: ts, last: ts, model: u16::MAX, pr: None });
                self.sess_idx.insert(id.to_string(), i);
                i
            }
        };
        let s = &mut self.sessions[i as usize];
        if let Some(c) = cwd.filter(|c| !c.is_empty()) {
            if ts >= s.last || s.cwd.is_empty() {
                s.cwd = c.to_string();
            }
        }
        // The main transcript names the session, a subagent's file doesn't.
        if !file.contains("subagents") && s.file.contains("subagents") {
            s.file = file.to_string();
        }
        s.first = s.first.min(ts);
        s.last = s.last.max(ts);
        i
    }

    fn line(&mut self, file: &str, raw: &[u8], horizon: i64) {
        self.lines += 1;
        // {"type":"pr-link","sessionId":…,"prNumber":…,"prUrl":…}: the PR the session made or works on.
        if memfind(raw, b"\"pr-link\"") {
            if let Ok(p) = serde_json::from_slice::<PrLink>(raw) {
                if let (Some(sid), Some(n), Some(url)) = (p.session_id, p.pr_number, p.pr_url) {
                    if url.starts_with("https://") {
                        let ts = p.timestamp.as_deref().and_then(parse_ts).unwrap_or(0);
                        let si = self.session(&sid, None, file, ts);
                        self.sessions[si as usize].pr = Some((n, url));
                    }
                }
            }
            return;
        }
        let has_usage = memfind(raw, b"\"usage\"");
        let maybe_limit = memfind(raw, b"limit");
        if !has_usage && !maybe_limit {
            return;
        }
        let Ok(l) = serde_json::from_slice::<Line>(raw) else { return };
        if l.t.as_deref() != Some("assistant") {
            return;
        }
        let Some(ts) = l.timestamp.as_deref().and_then(parse_ts) else { return };
        if ts < horizon {
            return;
        }
        let Some(m) = l.message else { return };
        let sid = l.session_id.clone().unwrap_or_else(|| file.to_string());
        let model = m.model.clone().unwrap_or_default();
        if maybe_limit && (l.api_error == Some(true) || model == "<synthetic>") {
            let text = m.content.as_ref().map(content_text).unwrap_or_default();
            if let Some((kind, reset_ms)) = parse_limit(&text) {
                let text: String = text.chars().take(300).collect();
                if !self.limits.iter().any(|x| x.ts == ts && x.text == text) {
                    self.limits.push(Limit { ts, text, kind, reset_ms, session: sid.clone() });
                }
            }
        }
        let Some(u) = m.usage else { return };
        if model == "<synthetic>" {
            return;
        }
        let key = match (&m.id, &l.request_id) {
            (Some(id), Some(req)) => Some(format!("{id}:{req}")),
            (Some(id), None) => Some(id.clone()),
            _ => None,
        };
        if let Some(k) = &key {
            if self.seen.contains_key(k) {
                return;
            }
            self.seen.insert(k.clone(), ts);
        }
        let created = u.cache_creation_input_tokens.unwrap_or(0);
        let cc = u.cache_creation.unwrap_or_default();
        let w1h = cc.ephemeral_1h_input_tokens.unwrap_or(0);
        let w5m = cc.ephemeral_5m_input_tokens.unwrap_or(0).max(created.saturating_sub(w1h));
        let (input, output, read) = (u.input_tokens.unwrap_or(0), u.output_tokens.unwrap_or(0), u.cache_read_input_tokens.unwrap_or(0));
        let cost = pricing::cost(&model, input, output, read, w5m, w1h);
        let mi = self.intern_model(&model);
        let si = self.session(&sid, l.cwd.as_deref(), file, ts);
        self.sessions[si as usize].model = mi;
        self.recs.push(Rec { key: key.map(String::into_boxed_str), ts, session: si, model: mi, input, output, cache_read: read, cache_write: w5m + w1h, cost });
    }

    /// Bytes appended to `file`, starting at the offset already read.
    pub fn feed(&mut self, file: &str, data: &[u8], horizon: i64) {
        self.bytes_read += data.len() as u64;
        let mut st = self.files.remove(file).unwrap_or_default();
        st.offset += data.len() as u64;
        let mut buf = std::mem::take(&mut st.partial);
        buf.extend_from_slice(data);
        let mut start = 0;
        while let Some(n) = memchr::memchr(b'\n', &buf[start..]) {
            let line = &buf[start..start + n];
            let line = line.strip_suffix(b"\r").unwrap_or(line);
            if !line.is_empty() {
                let line = line.to_vec();
                self.line(file, &line, horizon);
            }
            start += n + 1;
        }
        st.partial = buf[start..].to_vec();
        // Don't hold on to a runaway unfinished line.
        if st.partial.len() > 64 << 20 {
            st.partial.clear();
        }
        self.files.insert(file.to_string(), st);
    }

    /// A file got shorter than what was read: start it over.
    pub fn reset_file(&mut self, file: &str) {
        self.files.remove(file);
    }

    /// Drop records that fell out of the horizon.
    pub fn prune(&mut self, horizon: i64) {
        self.recs.retain(|r| r.ts >= horizon);
        self.limits.retain(|l| l.ts >= horizon);
        self.seen.retain(|_, ts| *ts >= horizon);
    }

    pub fn summary(&self, now: i64, day_start: i64) -> Summary {
        let mut recs: Vec<&Rec> = self.recs.iter().filter(|r| r.ts <= now).collect();
        recs.sort_by_key(|r| r.ts);
        let mut today = Totals::default();
        let mut week = Totals::default();
        let mut per_sess: HashMap<u32, (Totals, Totals)> = HashMap::new();
        let mut per_model: HashMap<u16, (Totals, Totals)> = HashMap::new();
        let mut hours = vec![0f64; 24];
        for r in &recs {
            let e = per_sess.entry(r.session).or_default();
            e.0.add(r);
            if r.ts >= now - WEEK {
                week.add(r);
                per_model.entry(r.model).or_default().1.add(r);
            }
            if r.ts >= day_start {
                today.add(r);
                e.1.add(r);
                per_model.entry(r.model).or_default().0.add(r);
            }
            let age = now - r.ts;
            if age < 24 * HOUR {
                hours[23 - (age / HOUR) as usize] += r.cost;
            }
        }
        let block = windows(&recs, FIVE_H, now);
        let weekly = windows(&recs, WEEK, now);
        let mut block_sess: HashMap<u32, Totals> = HashMap::new();
        if let Some(b) = &block {
            for r in recs.iter().filter(|r| r.ts >= b.start && r.ts < b.end) {
                block_sess.entry(r.session).or_default().add(r);
            }
        }
        let mut sessions: Vec<SessionOut> = per_sess
            .iter()
            .filter_map(|(&i, (all, td))| {
                let s = &self.sessions[i as usize];
                (s.last >= now - WEEK).then(|| SessionOut {
                    id: s.id.clone(),
                    cwd: s.cwd.clone(),
                    file: s.file.clone(),
                    first: s.first,
                    last: s.last,
                    model: self.models.get(s.model as usize).cloned().unwrap_or_default(),
                    totals: *all,
                    today: *td,
                    window: block_sess.get(&i).copied().unwrap_or_default(),
                    pr: s.pr.as_ref().map(|(n, u)| PrOut { number: *n, url: u.clone() }),
                })
            })
            .collect();
        sessions.sort_by(|a, b| b.last.cmp(&a.last));
        sessions.truncate(300);
        let mut models: Vec<ModelOut> = per_model
            .into_iter()
            .map(|(m, (t, w))| ModelOut { model: self.models[m as usize].clone(), today: t, week: w })
            .collect();
        models.sort_by(|a, b| b.week.cost.partial_cmp(&a.week.cost).unwrap_or(std::cmp::Ordering::Equal));
        let mut limits = self.limits.clone();
        limits.sort_by_key(|l| std::cmp::Reverse(l.ts));
        limits.truncate(10);
        Summary {
            now,
            account: self.account.clone(),
            today,
            week,
            block,
            weekly,
            sessions,
            models,
            limits,
            hours,
            files: self.files.len(),
            records: self.recs.len(),
            bytes_read: self.bytes_read,
            behind: self.behind,
            official: self.official.clone(),
            lines: self.lines,
            scans: self.scans,
            error: self.error.clone(),
            root: self.root.clone(),
        }
    }
}

fn memfind(h: &[u8], n: &[u8]) -> bool {
    memchr::memmem::find(h, n).is_some()
}

#[derive(Serialize, Debug, Clone)]
pub struct Window {
    pub start: i64,
    /// The (estimated) reset.
    pub end: i64,
    pub active: bool,
    pub first: i64,
    pub last: i64,
    pub totals: Totals,
}

/// The latest window: a window starts at the hour of the first message after
/// the previous one ended, and lasts `len`. Also ends early after a gap of
/// `len` without messages (same as ccusage).
fn windows(recs: &[&Rec], len: i64, now: i64) -> Option<Window> {
    let mut cur: Option<Window> = None;
    for r in recs {
        let start_new = match &cur {
            None => true,
            Some(w) => r.ts >= w.end || r.ts - w.last >= len,
        };
        if start_new {
            let start = r.ts - r.ts.rem_euclid(HOUR);
            cur = Some(Window { start, end: start + len, active: false, first: r.ts, last: r.ts, totals: Totals::default() });
        }
        let w = cur.as_mut().unwrap();
        w.last = r.ts;
        w.totals.add(r);
    }
    cur.map(|mut w| {
        w.active = now < w.end;
        w
    })
}

#[derive(Serialize)]
pub struct SessionOut {
    pub id: String,
    pub cwd: String,
    pub file: String,
    pub first: i64,
    pub last: i64,
    pub model: String,
    pub totals: Totals,
    pub today: Totals,
    /// Usage inside the current 5-hour window.
    pub window: Totals,
    /// The pull request Claude Code linked to it.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub pr: Option<PrOut>,
}

#[derive(Serialize, Debug, Clone)]
pub struct PrOut {
    pub number: u64,
    pub url: String,
}

#[derive(Serialize, Debug)]
pub struct ModelOut {
    pub model: String,
    pub today: Totals,
    pub week: Totals,
}

#[derive(Serialize)]
pub struct Summary {
    pub now: i64,
    pub account: Option<Account>,
    pub today: Totals,
    /// The last 7 days, rolling.
    pub week: Totals,
    /// The current (or last) 5-hour window, estimated.
    pub block: Option<Window>,
    /// The current (or last) weekly window, estimated.
    pub weekly: Option<Window>,
    pub sessions: Vec<SessionOut>,
    pub models: Vec<ModelOut>,
    /// Limit messages Claude Code wrote, newest first (exact).
    pub limits: Vec<Limit>,
    /// Estimated cost per hour over the last 24 hours, oldest first.
    pub hours: Vec<f64>,
    pub files: usize,
    pub records: usize,
    pub bytes_read: u64,
    pub behind: u64,
    pub official: Option<Official>,
    pub lines: u64,
    pub scans: u64,
    pub error: Option<String>,
    pub root: String,
}

/// One host's share of an account's usage.
#[derive(Serialize, Debug)]
pub struct HostShare {
    pub server: String,
    pub today: Totals,
    pub week: Totals,
    /// In the account's current 5-hour / weekly window.
    pub block: Totals,
    pub weekly: Totals,
}

/// Usage of one Claude account, merged over every connected host signed in to it.
#[derive(Serialize, Debug)]
pub struct AccountOut {
    /// None when no host said which account it uses.
    pub account: Option<Account>,
    pub now: i64,
    pub today: Totals,
    pub week: Totals,
    pub block: Option<Window>,
    pub weekly: Option<Window>,
    pub models: Vec<ModelOut>,
    /// Newest first, from any host; `session` is `<server>:<session id>`.
    pub limits: Vec<Limit>,
    pub hours: Vec<f64>,
    pub hosts: Vec<HostShare>,
}

/// Group hosts by account and compute each account's windows from the merged
/// records. Hosts that don't name an account join the only named one, if
/// there is exactly one; otherwise they form an account of their own.
pub fn account_summary(stores: &[(String, &Store)], now: i64, day_start: i64) -> Vec<AccountOut> {
    let named: Vec<&Account> = {
        let mut v: Vec<&Account> = stores.iter().filter_map(|(_, s)| s.account.as_ref()).collect();
        v.sort_by(|a, b| a.uuid.cmp(&b.uuid));
        v.dedup_by(|a, b| a.uuid == b.uuid);
        v
    };
    let group_of = |s: &Store| -> Option<String> {
        match (&s.account, named.len()) {
            (Some(a), _) => Some(a.uuid.clone()),
            (None, 1) => Some(named[0].uuid.clone()),
            (None, _) => None,
        }
    };
    let mut groups: Vec<(Option<String>, Vec<(&String, &Store)>)> = Vec::new();
    for (id, st) in stores {
        let g = group_of(st);
        match groups.iter_mut().find(|(k, _)| *k == g) {
            Some((_, v)) => v.push((id, *st)),
            None => groups.push((g, vec![(id, *st)])),
        }
    }
    let mut out = Vec::new();
    for (g, members) in groups {
        let account = g.as_ref().and_then(|u| named.iter().find(|a| &a.uuid == u).map(|a| (*a).clone()));
        // Merge, one record per reply.
        let mut seen = std::collections::HashSet::new();
        let mut recs: Vec<(usize, &Rec)> = Vec::new();
        for (hi, (_, st)) in members.iter().enumerate() {
            for r in st.recs.iter().filter(|r| r.ts <= now) {
                if let Some(k) = &r.key {
                    if !seen.insert(k.as_ref()) {
                        continue;
                    }
                }
                recs.push((hi, r));
            }
        }
        recs.sort_by_key(|(_, r)| r.ts);
        let only: Vec<&Rec> = recs.iter().map(|(_, r)| *r).collect();
        let block = windows(&only, FIVE_H, now);
        let weekly = windows(&only, WEEK, now);
        let mut today = Totals::default();
        let mut week = Totals::default();
        let mut hours = vec![0f64; 24];
        let mut per_model: HashMap<&str, (Totals, Totals)> = HashMap::new();
        let mut hosts: Vec<HostShare> = members
            .iter()
            .map(|(id, _)| HostShare { server: (*id).clone(), today: Totals::default(), week: Totals::default(), block: Totals::default(), weekly: Totals::default() })
            .collect();
        for (hi, r) in &recs {
            let h = &mut hosts[*hi];
            let model = members[*hi].1.models.get(r.model as usize).map(String::as_str).unwrap_or("");
            if r.ts >= now - WEEK {
                week.add(r);
                h.week.add(r);
                per_model.entry(model).or_default().1.add(r);
            }
            if r.ts >= day_start {
                today.add(r);
                h.today.add(r);
                per_model.entry(model).or_default().0.add(r);
            }
            if block.as_ref().is_some_and(|b| r.ts >= b.start && r.ts < b.end) {
                h.block.add(r);
            }
            if weekly.as_ref().is_some_and(|w| r.ts >= w.start && r.ts < w.end) {
                h.weekly.add(r);
            }
            let age = now - r.ts;
            if age < 24 * HOUR {
                hours[23 - (age / HOUR) as usize] += r.cost;
            }
        }
        let mut models: Vec<ModelOut> = per_model.into_iter().map(|(m, (t, w))| ModelOut { model: m.to_string(), today: t, week: w }).collect();
        models.sort_by(|a, b| b.week.cost.partial_cmp(&a.week.cost).unwrap_or(std::cmp::Ordering::Equal));
        let mut limits: Vec<Limit> = members
            .iter()
            .flat_map(|(id, st)| st.limits.iter().map(move |l| Limit { session: format!("{id}:{}", l.session), ..l.clone() }))
            .collect();
        limits.sort_by_key(|l| std::cmp::Reverse(l.ts));
        limits.dedup_by(|a, b| a.ts == b.ts && a.text == b.text);
        limits.truncate(10);
        out.push(AccountOut { account, now, today, week, block, weekly, models, limits, hours, hosts });
    }
    out
}

/// `"accountUuid": "…"` and `"emailAddress": "…"` from a `.claude.json` (only
/// the `oauthAccount` object; tokens live elsewhere and are never read).
pub fn parse_account(text: &str) -> Option<Account> {
    let v: serde_json::Value = serde_json::from_str(text).ok()?;
    let a = v.get("oauthAccount")?;
    let uuid = a.get("accountUuid")?.as_str()?.to_string();
    let email = a.get("emailAddress").and_then(|e| e.as_str()).unwrap_or("").to_string();
    (!uuid.is_empty()).then_some(Account { uuid, email })
}

/// The same from grep output lines (`"accountUuid": "…"`), for remote hosts.
pub fn parse_account_lines(text: &str) -> Option<Account> {
    let val = |k: &str| {
        text.lines().find_map(|l| {
            let rest = l.trim().strip_prefix(&format!("\"{k}\""))?.trim_start().strip_prefix(':')?.trim();
            let rest = rest.strip_prefix('"')?;
            Some(rest[..rest.find('"')?].to_string())
        })
    };
    let uuid = val("accountUuid").filter(|u| !u.is_empty())?;
    Some(Account { uuid, email: val("emailAddress").unwrap_or_default() })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn line(ts: &str, id: &str, req: &str, model: &str, i: u64, o: u64) -> String {
        format!(
            r#"{{"type":"assistant","timestamp":"{ts}","sessionId":"s1","cwd":"C:\\p","requestId":"{req}","message":{{"id":"{id}","model":"{model}","usage":{{"input_tokens":{i},"output_tokens":{o},"cache_creation_input_tokens":100,"cache_read_input_tokens":1000}}}}}}"#
        )
    }

    #[test]
    fn ts() {
        assert_eq!(parse_ts("1970-01-01T00:00:01.5Z"), Some(1500));
        assert_eq!(parse_ts("2026-12-07T10:00:00+02:00"), parse_ts("2026-12-07T08:00:00Z"));
    }

    #[test]
    fn pr_link() {
        let mut s = Store::default();
        let t0 = parse_ts("2026-12-07T08:20:00Z").unwrap();
        let data = [
            line("2026-12-07T08:20:00Z", "m1", "r1", "claude-sonnet-4-5", 10, 20),
            r#"{"type":"pr-link","sessionId":"s1","prNumber":7,"prUrl":"https://github.com/o/r/pull/7","prRepository":"o/r","timestamp":"2026-12-07T08:21:00Z"}"#.to_string(),
            r#"{"type":"pr-link","sessionId":"s1","prNumber":8,"prUrl":"javascript:alert(1)","timestamp":"2026-12-07T08:22:00Z"}"#.to_string(),
        ]
        .join("\n")
            + "\n";
        s.feed("f", data.as_bytes(), 0);
        let sum = s.summary(t0 + 3_600_000, t0 - 3_600_000);
        let pr = sum.sessions[0].pr.as_ref().unwrap();
        assert_eq!((pr.number, pr.url.as_str()), (7, "https://github.com/o/r/pull/7"));
    }
    #[test]
    fn dedupe_and_windows() {
        let mut s = Store::default();
        let t0 = parse_ts("2026-12-07T08:20:00Z").unwrap();
        let data = [
            line("2026-12-07T08:20:00Z", "m1", "r1", "claude-sonnet-4-5", 10, 20),
            line("2026-12-07T08:20:01Z", "m1", "r1", "claude-sonnet-4-5", 10, 20),
            line("2026-12-07T12:30:00Z", "m2", "r2", "claude-sonnet-4-5", 1, 2),
            line("2026-12-07T13:10:00Z", "m3", "r3", "claude-sonnet-4-5", 1, 2),
        ]
        .join("\n");
        s.feed("f", data.as_bytes(), 0);
        // The last line has no newline yet.
        assert_eq!(s.recs.len(), 2);
        s.feed("f", b"\n", 0);
        assert_eq!(s.recs.len(), 3);
        let sum = s.summary(t0 + 5 * HOUR + 30 * 60_000, 0);
        let b = sum.block.unwrap();
        // 08:20 starts a window at 08:00 that ends 13:00; 13:10 starts a new one.
        assert_eq!(b.start, parse_ts("2026-12-07T13:00:00Z").unwrap());
        assert_eq!(b.totals.messages, 1);
        assert_eq!(sum.today.messages, 3);
        assert_eq!(sum.today.input, 12);
    }

    #[test]
    fn accounts_merge() {
        let mut a = Store::default();
        let mut b = Store::default();
        let c = Store::default();
        a.account = Some(Account { uuid: "u1".into(), email: "a@example.com".into() });
        // b names no account: joins u1, the only named one.
        a.feed("f", (line("2026-12-07T08:20:00Z", "m1", "r1", "claude-sonnet-4-5", 10, 20) + "\n").as_bytes(), 0);
        b.feed("f", (line("2026-12-07T10:40:00Z", "m2", "r2", "claude-opus-4-5", 1, 2) + "\n").as_bytes(), 0);
        // The same reply seen on two hosts counts once.
        b.feed("g", (line("2026-12-07T08:20:00Z", "m1", "r1", "claude-sonnet-4-5", 10, 20) + "\n").as_bytes(), 0);
        let now = parse_ts("2026-12-07T11:00:00Z").unwrap();
        let out = account_summary(&[("pc".into(), &a), ("devbox".into(), &b)], now, 0);
        assert_eq!(out.len(), 1);
        let acc = &out[0];
        assert_eq!(acc.account.as_ref().unwrap().uuid, "u1");
        let blk = acc.block.as_ref().unwrap();
        // One window from 08:00 holds both hosts' replies.
        assert_eq!(blk.start, parse_ts("2026-12-07T08:00:00Z").unwrap());
        assert_eq!(blk.totals.messages, 2);
        assert_eq!(acc.hosts[0].block.messages, 1);
        assert_eq!(acc.hosts[1].block.messages, 1);
        // Two named accounts stay apart; an unnamed host is its own group.
        b.account = Some(Account { uuid: "u2".into(), email: String::new() });
        assert_eq!(account_summary(&[("pc".into(), &a), ("devbox".into(), &b), ("x".into(), &c)], now, 0).len(), 3);
    }

    #[test]
    fn account_parse() {
        let j = r#"{"numStartups":3,"oauthAccount":{"accountUuid":"abc-1","emailAddress":"x@example.com","organizationUuid":"o"}}"#;
        assert_eq!(parse_account(j).unwrap(), Account { uuid: "abc-1".into(), email: "x@example.com".into() });
        let g = "  \"accountUuid\": \"abc-1\",\n    \"emailAddress\": \"x@example.com\",";
        assert_eq!(parse_account_lines(g).unwrap(), Account { uuid: "abc-1".into(), email: "x@example.com".into() });
        assert!(parse_account("{}").is_none());
    }

    #[test]
    fn limits() {
        assert_eq!(parse_limit("Claude AI usage limit reached|1754557200"), Some(("5h".into(), Some(1754557200000))));
        assert_eq!(parse_limit("Weekly limit reached ∙ resets Oct 9, 5pm").unwrap().0, "weekly");
        assert_eq!(parse_limit("5-hour limit reached ∙ resets 3pm").unwrap().0, "5h");
        assert!(parse_limit("rate limits are fine").is_none());
    }
}
