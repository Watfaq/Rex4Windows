//! One long-lived `sh` per remote host (over `ssh -T host sh`, or `wsl.exe -d
//! distro -- sh`) for usage polling: each request writes a small script to its
//! stdin and reads the output up to an end marker, so polling doesn't open a
//! new SSH connection every few seconds. Read-only scripts: they print system
//! counters, list transcript files, and read the bytes appended to them.

use super::{ProcRes, Resources, now_ms};
use anyhow::{Context, Result, anyhow, bail};
use std::collections::HashMap;
use std::process::Stdio;
use std::time::{Duration, Instant};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::process::{Child, ChildStdin, ChildStdout, Command};

pub struct Shell {
    _child: Child,
    stdin: ChildStdin,
    out: ChildStdout,
    buf: Vec<u8>,
    n: u64,
    nonce: u64,
}

impl Shell {
    pub fn spawn(mut cmd: Command) -> Result<Self> {
        #[cfg(windows)]
        cmd.creation_flags(crate::rex::transport::CREATE_NO_WINDOW);
        let mut child = cmd
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .kill_on_drop(true)
            .spawn()
            .context("starting the usage shell")?;
        crate::childjob::adopt(&child);
        let stdin = child.stdin.take().ok_or_else(|| anyhow!("no stdin"))?;
        let out = child.stdout.take().ok_or_else(|| anyhow!("no stdout"))?;
        let nonce = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_nanos() as u64).unwrap_or(7);
        Ok(Self { _child: child, stdin, out, buf: Vec::new(), n: 0, nonce })
    }

    /// Run a script; its output up to the end marker.
    pub async fn run(&mut self, script: &str, timeout: Duration) -> Result<Vec<u8>> {
        self.n += 1;
        let tag = format!("__R4W_{}_{}__", self.nonce, self.n);
        let marker = format!("\n{tag}\n");
        let full = format!("{{\n{script}\n}} </dev/null 2>/dev/null\nprintf '\\n%s\\n' '{tag}'\n");
        self.stdin.write_all(full.as_bytes()).await?;
        self.stdin.flush().await?;
        let deadline = tokio::time::Instant::now() + timeout;
        let mut chunk = vec![0u8; 64 * 1024];
        // Only what came since is searched: from the start each time, a first read of many
        // megabytes kept a core busy for a minute per host.
        let mut from = 0;
        loop {
            if let Some(pos) = find(&self.buf[from..], marker.as_bytes()).map(|p| from + p) {
                let out = self.buf[..pos].to_vec();
                self.buf.drain(..pos + marker.len());
                return Ok(out);
            }
            from = self.buf.len().saturating_sub(marker.len());
            let n = tokio::time::timeout_at(deadline, self.out.read(&mut chunk)).await.map_err(|_| anyhow!("timed out"))??;
            if n == 0 {
                bail!("the shell ended");
            }
            self.buf.extend_from_slice(&chunk[..n]);
            if self.buf.len() > 256 << 20 {
                bail!("too much output");
            }
        }
    }
}

fn find(h: &[u8], n: &[u8]) -> Option<usize> {
    memchr::memmem::find(h, n)
}

/// `'...'` for sh.
pub fn quote(s: &str) -> String {
    format!("'{}'", s.replace('\'', r"'\''"))
}

// ---------------------------------------------------------------- resources

/// Prints the OS, CPU counters, memory and (with ps=1) per-process counters.
/// Linux: /proc/stat deltas; per process utime+stime ticks and RSS pages.
/// macOS: ps %CPU (a decaying average) and vm_stat.
pub fn resource_script(ps: bool) -> String {
    format!(
        r#"P={ps}
echo "@os $(uname -s)"
[ -r /etc/os-release ] && echo "@distro $(. /etc/os-release 2>/dev/null; echo "${{ID:-}}")"
if [ -r /proc/stat ]; then
  head -n 1 /proc/stat
  grep -E '^(MemTotal|MemAvailable|MemFree|Buffers|Cached):' /proc/meminfo
  echo "@ncpu $(getconf _NPROCESSORS_ONLN 2>/dev/null || grep -c ^processor /proc/cpuinfo)"
  echo "@page $(getconf PAGESIZE 2>/dev/null || echo 4096)"
  echo "@tck $(getconf CLK_TCK 2>/dev/null || echo 100)"
  [ -r /proc/loadavg ] && echo "@load $(cut -d' ' -f1-3 /proc/loadavg)"
  if [ "$P" = 1 ]; then echo "@ps"; cat /proc/[0-9]*/stat 2>/dev/null | sed 's/ (.*) / x /' | awk '{{print $1, $4, $14+$15, $24}}'; fi
else
  echo "@ncpu $(sysctl -n hw.ncpu)"
  echo "@memsize $(sysctl -n hw.memsize)"
  vm_stat
  echo "@load $(sysctl -n vm.loadavg | tr -d '{{}}')"
  echo "@psmac"; ps -A -o pid= -o ppid= -o pcpu= -o rss=
fi"#,
        ps = if ps { 1 } else { 0 }
    )
}

#[derive(Default)]
pub struct RemotePrev {
    sys: Option<(u64, u64)>,
    at: Option<Instant>,
    procs: HashMap<u32, u64>,
}

pub fn parse_resources(text: &str, roots: &[u32], prev: &mut RemotePrev, source: &str) -> Resources {
    let now = Instant::now();
    let mut os = String::new();
    let mut distro = None;
    let (mut cores, mut page, mut tck) = (1u32, 4096u64, 100u64);
    let mut mem: HashMap<String, u64> = HashMap::new();
    let mut memsize = 0u64;
    let mut load = None;
    let mut sys = None;
    let mut mode = 0; // 1 linux ps, 2 mac ps
    let mut rows: Vec<(u32, u32, f64, u64)> = Vec::new();
    let mut vm: HashMap<String, u64> = HashMap::new();
    for l in text.lines() {
        let l = l.trim();
        if let Some(v) = l.strip_prefix("@os ") {
            os = v.to_string();
        } else if let Some(v) = l.strip_prefix("@distro ") {
            distro = Some(v.trim().to_lowercase()).filter(|d| !d.is_empty());
        } else if let Some(v) = l.strip_prefix("@ncpu ") {
            cores = v.trim().parse().unwrap_or(1).max(1);
        } else if let Some(v) = l.strip_prefix("@page ") {
            page = v.trim().parse().unwrap_or(4096);
        } else if let Some(v) = l.strip_prefix("@tck ") {
            tck = v.trim().parse().unwrap_or(100).max(1);
        } else if let Some(v) = l.strip_prefix("@memsize ") {
            memsize = v.trim().parse().unwrap_or(0);
        } else if let Some(v) = l.strip_prefix("@load ") {
            let n: Vec<f64> = v.split_whitespace().filter_map(|x| x.parse().ok()).collect();
            if n.len() >= 3 {
                load = Some([n[0], n[1], n[2]]);
            }
        } else if l == "@ps" {
            mode = 1;
        } else if l == "@psmac" {
            mode = 2;
        } else if mode > 0 {
            let f: Vec<&str> = l.split_whitespace().collect();
            if f.len() >= 4 {
                if let (Ok(pid), Ok(ppid), Ok(c), Ok(m)) = (f[0].parse(), f[1].parse(), f[2].parse::<f64>(), f[3].parse::<u64>()) {
                    rows.push((pid, ppid, c, if mode == 1 { m * page } else { m * 1024 }));
                }
            }
        } else if l.starts_with("cpu ") {
            let n: Vec<u64> = l.split_whitespace().skip(1).take(8).filter_map(|x| x.parse().ok()).collect();
            if n.len() >= 4 {
                let idle = n[3] + n.get(4).copied().unwrap_or(0);
                let total: u64 = n.iter().sum();
                sys = Some((idle, total));
            }
        } else if l.contains("page size of") {
            if let Some(n) = l.split_whitespace().find_map(|w| w.parse::<u64>().ok()) {
                page = n;
            }
        } else if let Some((k, v)) = l.split_once(':') {
            let num: Option<u64> = v.trim().trim_end_matches(" kB").trim_end_matches('.').trim().parse().ok();
            if let Some(n) = num {
                if l.starts_with("Pages ") {
                    vm.insert(k.to_string(), n);
                } else {
                    mem.insert(k.to_string(), n * 1024);
                }
            }
        }
    }
    let wall = prev.at.map(|a| now.duration_since(a).as_secs_f64()).unwrap_or(0.0);
    let mac = mode == 2;
    let mut cpu = None;
    if let Some((idle, total)) = sys {
        if let Some((pi, pt)) = prev.sys {
            let dt = total.saturating_sub(pt);
            if dt > 0 {
                cpu = Some((dt.saturating_sub(idle.saturating_sub(pi))) as f64 * 100.0 / dt as f64);
            }
        }
        prev.sys = Some((idle, total));
    }
    if mac {
        let sum: f64 = rows.iter().map(|r| r.2).sum();
        cpu = Some((sum / cores as f64).min(100.0));
    }
    let (mem_used, mem_total) = if mac {
        let used = (vm.get("Pages active").copied().unwrap_or(0)
            + vm.get("Pages wired down").copied().unwrap_or(0)
            + vm.get("Pages occupied by compressor").copied().unwrap_or(0))
            * page;
        (used, memsize)
    } else {
        let total = mem.get("MemTotal").copied().unwrap_or(0);
        let avail = mem.get("MemAvailable").copied().unwrap_or_else(|| {
            mem.get("MemFree").copied().unwrap_or(0) + mem.get("Buffers").copied().unwrap_or(0) + mem.get("Cached").copied().unwrap_or(0)
        });
        (total.saturating_sub(avail), total)
    };
    let mut procs = Vec::new();
    if !roots.is_empty() && !rows.is_empty() {
        let links: Vec<(u32, u32)> = rows.iter().map(|r| (r.0, r.1)).collect();
        let kids = super::sysres::children_of(&links);
        let by_pid: HashMap<u32, (f64, u64)> = rows.iter().map(|r| (r.0, (r.2, r.3))).collect();
        for &root in roots {
            if !by_pid.contains_key(&root) {
                continue;
            }
            let mut r = ProcRes { pid: root, cpu: Some(0.0), mem: 0, count: 0 };
            let mut known = mac;
            for pid in super::sysres::tree(root, &kids) {
                let Some(&(c, m)) = by_pid.get(&pid) else { continue };
                r.count += 1;
                r.mem += m;
                if mac {
                    *r.cpu.as_mut().unwrap() += c / cores as f64;
                } else if let Some(&pt) = prev.procs.get(&pid) {
                    if wall > 0.0 {
                        *r.cpu.as_mut().unwrap() += (c as u64).saturating_sub(pt) as f64 * 100.0 / (tck as f64 * wall * cores as f64);
                        known = true;
                    }
                }
            }
            if !known {
                r.cpu = None;
            }
            procs.push(r);
        }
        if !mac {
            prev.procs = rows.iter().map(|r| (r.0, r.2 as u64)).collect();
        }
    }
    prev.at = Some(now);
    Resources { os, distro, cpu, cores, mem_used, mem_total, load, procs, at: now_ms(), source: source.into(), approx: mac }
}

// ---------------------------------------------------------------- transcripts

/// Lists transcripts changed in the last `days` days as "size mtime path".
/// `$REX4W_CLAUDE_HOME` (tests) or `$CLAUDE_CONFIG_DIR`, else ~/.claude and
/// ~/.config/claude.
pub fn list_script(days: u32) -> String {
    format!(
        r#"if [ -n "${{REX4W_CLAUDE_HOME:-}}" ]; then RS="$REX4W_CLAUDE_HOME"; elif [ -n "${{CLAUDE_CONFIG_DIR:-}}" ]; then RS=$(echo "$CLAUDE_CONFIG_DIR" | tr ',' ' '); else RS="$HOME/.claude $HOME/.config/claude"; fi
ACCT=
for R in $RS; do
  command -v cygpath >/dev/null 2>&1 && R=$(cygpath -u "$R")
  if [ -z "$ACCT" ]; then for F in "$R/.claude.json" "$(dirname "$R")/.claude.json"; do
    [ -f "$F" ] || continue
    grep -oE '"(accountUuid|emailAddress)" *: *"[^"]*"' "$F" 2>/dev/null | head -n 2 | sed 's/^/@acct /'; ACCT=1; break
  done; fi
  [ -f "$R/rex4w-usage.json" ] && echo "@official $(head -c 2000 "$R/rex4w-usage.json" | tr -d '\r\n')"
  [ -d "$R/projects" ] || continue
  echo "@root $R"
  find "$R/projects" -name '*.jsonl' -type f -mtime -{days} -exec sh -c 'stat -c "%s %Y %n" "$@" 2>/dev/null || stat -f "%z %m %N" "$@"' _ {{}} +
done"#
    )
}

pub struct Listed {
    pub roots: Vec<String>,
    /// `"accountUuid": "…"` lines from `.claude.json`.
    pub account: String,
    /// The account's official use, where the status line script keeps it.
    pub official: Option<super::claude::Official>,
    pub files: Vec<(u64, i64, String)>,
}

pub fn parse_list(text: &str) -> Listed {
    let mut l = Listed { roots: vec![], account: String::new(), official: None, files: vec![] };
    for line in text.lines() {
        if let Some(a) = line.strip_prefix("@acct ") {
            l.account.push_str(a);
            l.account.push('\n');
            continue;
        }
        if let Some(o) = line.strip_prefix("@official ") {
            l.official = l.official.or_else(|| super::claude::parse_official(o));
            continue;
        }
        if let Some(r) = line.strip_prefix("@root ") {
            l.roots.push(r.to_string());
            continue;
        }
        let mut it = line.splitn(3, ' ');
        if let (Some(s), Some(m), Some(p)) = (it.next(), it.next(), it.next()) {
            if let (Ok(s), Ok(m)) = (s.parse(), m.parse::<i64>()) {
                l.files.push((s, m * 1000, p.to_string()));
            }
        }
    }
    l
}

/// Reads `(path, offset, max)` pieces; each is followed by a marker line so
/// the bytes of each file can be told apart.
pub fn read_script(reads: &[(String, u64, u64)], tag: &str) -> String {
    let mut s = String::new();
    for (i, (p, off, max)) in reads.iter().enumerate() {
        s.push_str(&format!("tail -c +{} {} | head -c {}; printf '\\n%s %d\\n' '{tag}' {i}\n", off + 1, quote(p), max));
    }
    s
}

pub fn split_reads(out: &[u8], tag: &str, n: usize) -> Vec<Vec<u8>> {
    let mut res = Vec::with_capacity(n);
    let mut rest = out;
    for i in 0..n {
        let m = format!("\n{tag} {i}\n");
        match find(rest, m.as_bytes()) {
            Some(p) => {
                res.push(rest[..p].to_vec());
                rest = &rest[p + m.len()..];
            }
            None => break,
        }
    }
    res
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn official_use() {
        let l = parse_list("@official {\"host\":\"a\",\"five_hour\":{\"used_percentage\":43.5,\"resets_at\":1797064949,\"at\":1797055949}}\n@root /r\n");
        let o = l.official.unwrap();
        assert_eq!((o.five_hour.unwrap().used_percentage, o.seven_day.is_none()), (43.5, true));
        assert!(parse_list("@official {\"host\":\"a\"}").official.is_none() && parse_list("@official {\"fi").official.is_none());
    }
    #[test]
    fn linux_parse() {
        let mut prev = RemotePrev::default();
        let a = "@os Linux\ncpu  100 0 100 800 0 0 0 0 0 0\nMemTotal: 1000 kB\nMemAvailable: 400 kB\n@ncpu 2\n@page 4096\n@tck 100\n@ps\n1 0 10 5\n2 1 20 10\n3 2 5 1\n";
        let r = parse_resources(a, &[2], &mut prev, "ssh");
        assert_eq!(r.mem_used, 600 * 1024);
        assert!(r.cpu.is_none());
        assert_eq!(r.procs[0].count, 2);
        assert_eq!(r.procs[0].mem, 11 * 4096);
        let b = "@os Linux\ncpu  150 0 150 900 0 0 0 0\nMemTotal: 1000 kB\nMemAvailable: 400 kB\n@ncpu 2\n@ps\n2 1 30 10\n3 2 5 1\n";
        let r = parse_resources(b, &[2], &mut prev, "ssh");
        assert!((r.cpu.unwrap() - 50.0).abs() < 1e-9);
    }
    /// Much output at once (the first read of a host's transcripts) isn't searched over and over.
    #[tokio::test]
    async fn big_output() {
        let Ok(sh) = std::env::var("REX4W_TEST_SH").or_else(|_| Ok::<_, ()>("C:/Program Files/Git/bin/sh.exe".into())) else { return };
        if !std::path::Path::new(&sh).exists() {
            return;
        }
        let mut s = Shell::spawn(Command::new(sh)).unwrap();
        let t = Instant::now();
        let out = s.run("head -c 50000000 /dev/zero | tr '\\0' 'x'", Duration::from_secs(100)).await.unwrap();
        assert_eq!(out.len(), 50_000_000);
        println!("50 MB in {:?}", t.elapsed());
        assert_eq!(s.run("echo after", Duration::from_secs(10)).await.unwrap(), b"after\n");
    }
    #[test]
    fn reads() {
        let out = b"abc\n\nT 0\n{\"x\":1}\n\nT 1\n";
        let r = split_reads(out, "T", 2);
        assert_eq!(r, vec![b"abc\n".to_vec(), b"{\"x\":1}\n".to_vec()]);
    }
}
