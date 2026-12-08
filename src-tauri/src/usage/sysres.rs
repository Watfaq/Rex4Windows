//! CPU and memory of this PC and of process trees on it, from Win32:
//! GetSystemTimes (CPU, as a delta between two calls), GlobalMemoryStatusEx,
//! a Toolhelp process snapshot (parent links) and GetProcessTimes /
//! GetProcessMemoryInfo per process. Process CPU is a share of the whole
//! machine (like Task Manager); memory is the working set.

use super::{ProcRes, Resources};
use std::collections::{HashMap, HashSet};
use std::time::Instant;

#[derive(Default)]
pub struct LocalPrev {
    sys: Option<(Instant, u64, u64)>,
    /// (pid, creation time) → CPU time (100 ns), with when it was read.
    procs: HashMap<(u32, u64), (Instant, u64)>,
}

#[cfg(windows)]
mod win {
    use windows_sys::Win32::Foundation::{CloseHandle, FILETIME, INVALID_HANDLE_VALUE};
    use windows_sys::Win32::System::Diagnostics::ToolHelp::{
        CreateToolhelp32Snapshot, PROCESSENTRY32W, Process32FirstW, Process32NextW, TH32CS_SNAPPROCESS,
    };
    use windows_sys::Win32::System::ProcessStatus::{GetProcessMemoryInfo, PROCESS_MEMORY_COUNTERS};
    use windows_sys::Win32::System::SystemInformation::{GlobalMemoryStatusEx, MEMORYSTATUSEX};
    use windows_sys::Win32::System::Threading::{GetProcessTimes, GetSystemTimes, OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION};

    fn ft(f: &FILETIME) -> u64 {
        ((f.dwHighDateTime as u64) << 32) | f.dwLowDateTime as u64
    }

    /// (idle, busy) CPU time in 100 ns units, summed over all cores.
    pub fn system_times() -> Option<(u64, u64)> {
        let (mut i, mut k, mut u) = (FILETIME { dwLowDateTime: 0, dwHighDateTime: 0 }, FILETIME { dwLowDateTime: 0, dwHighDateTime: 0 }, FILETIME { dwLowDateTime: 0, dwHighDateTime: 0 });
        // SAFETY: three valid out pointers.
        if unsafe { GetSystemTimes(&mut i, &mut k, &mut u) } == 0 {
            return None;
        }
        let idle = ft(&i);
        // Kernel time includes idle time.
        Some((idle, (ft(&k) + ft(&u)).saturating_sub(idle)))
    }

    pub fn memory() -> (u64, u64) {
        let mut m: MEMORYSTATUSEX = unsafe { std::mem::zeroed() };
        m.dwLength = std::mem::size_of::<MEMORYSTATUSEX>() as u32;
        // SAFETY: dwLength set, valid pointer.
        if unsafe { GlobalMemoryStatusEx(&mut m) } == 0 {
            return (0, 0);
        }
        (m.ullTotalPhys - m.ullAvailPhys, m.ullTotalPhys)
    }

    /// pid → parent pid for every process.
    pub fn parents() -> Vec<(u32, u32)> {
        let mut out = Vec::new();
        // SAFETY: plain Toolhelp snapshot walk; the handle is closed below.
        unsafe {
            let snap = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
            if snap == INVALID_HANDLE_VALUE || snap.is_null() {
                return out;
            }
            let mut e: PROCESSENTRY32W = std::mem::zeroed();
            e.dwSize = std::mem::size_of::<PROCESSENTRY32W>() as u32;
            let mut ok = Process32FirstW(snap, &mut e);
            while ok != 0 {
                out.push((e.th32ProcessID, e.th32ParentProcessID));
                ok = Process32NextW(snap, &mut e);
            }
            CloseHandle(snap);
        }
        out
    }

    /// (creation time, CPU time, working set) of one process.
    pub fn process(pid: u32) -> Option<(u64, u64, u64)> {
        // SAFETY: the handle is checked and closed; out pointers are valid.
        unsafe {
            let h = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
            if h.is_null() {
                return None;
            }
            let z = || FILETIME { dwLowDateTime: 0, dwHighDateTime: 0 };
            let (mut c, mut e, mut k, mut u) = (z(), z(), z(), z());
            let times = GetProcessTimes(h, &mut c, &mut e, &mut k, &mut u) != 0;
            let mut m: PROCESS_MEMORY_COUNTERS = std::mem::zeroed();
            m.cb = std::mem::size_of::<PROCESS_MEMORY_COUNTERS>() as u32;
            let mem = GetProcessMemoryInfo(h, &mut m, m.cb) != 0;
            CloseHandle(h);
            times.then(|| (ft(&c), ft(&k) + ft(&u), if mem { m.WorkingSetSize as u64 } else { 0 }))
        }
    }
}

/// Descendants of `root` (itself included), given pid → parent links.
pub fn tree(root: u32, children: &HashMap<u32, Vec<u32>>) -> Vec<u32> {
    let mut out = vec![root];
    let mut seen: HashSet<u32> = HashSet::from([root]);
    let mut i = 0;
    while i < out.len() {
        if let Some(kids) = children.get(&out[i]) {
            for &k in kids {
                if seen.insert(k) {
                    out.push(k);
                }
            }
        }
        i += 1;
    }
    out
}

pub fn children_of(links: &[(u32, u32)]) -> HashMap<u32, Vec<u32>> {
    let mut m: HashMap<u32, Vec<u32>> = HashMap::new();
    for &(pid, ppid) in links {
        if pid != ppid && pid != 0 {
            m.entry(ppid).or_default().push(pid);
        }
    }
    m
}

#[cfg(windows)]
pub fn sample(roots: &[u32], prev: &mut LocalPrev) -> Resources {
    let now = Instant::now();
    let cores = std::thread::available_parallelism().map(|n| n.get() as u32).unwrap_or(1);
    let mut cpu = None;
    if let Some((idle, busy)) = win::system_times() {
        if let Some((_, pi, pb)) = prev.sys {
            let (di, db) = (idle.saturating_sub(pi), busy.saturating_sub(pb));
            if di + db > 0 {
                cpu = Some(db as f64 * 100.0 / (di + db) as f64);
            }
        }
        prev.sys = Some((now, idle, busy));
    }
    let (mem_used, mem_total) = win::memory();
    let mut procs = Vec::new();
    if !roots.is_empty() {
        let kids = children_of(&win::parents());
        let mut next: HashMap<(u32, u64), (Instant, u64)> = HashMap::new();
        for &root in roots {
            let mut r = ProcRes { pid: root, cpu: Some(0.0), mem: 0, count: 0 };
            let mut known = false;
            for pid in tree(root, &kids) {
                let Some((created, t, ws)) = win::process(pid) else { continue };
                r.count += 1;
                r.mem += ws;
                if let Some((at, pt)) = prev.procs.get(&(pid, created)) {
                    let wall = now.duration_since(*at).as_nanos() as f64 / 100.0;
                    if wall > 0.0 {
                        *r.cpu.as_mut().unwrap() += t.saturating_sub(*pt) as f64 * 100.0 / (wall * cores as f64);
                        known = true;
                    }
                }
                next.insert((pid, created), (now, t));
            }
            if !known {
                r.cpu = None;
            }
            if r.count > 0 {
                procs.push(r);
            }
        }
        prev.procs = next;
    }
    Resources {
        os: "Windows".into(),
        distro: None,
        cpu,
        cores,
        mem_used,
        mem_total,
        load: None,
        procs,
        at: super::now_ms(),
        source: "native".into(),
        approx: false,
    }
}

#[cfg(not(windows))]
pub fn sample(_roots: &[u32], _prev: &mut LocalPrev) -> Resources {
    Resources { os: std::env::consts::OS.into(), distro: None, cpu: None, cores: 1, mem_used: 0, mem_total: 0, load: None, procs: vec![], at: super::now_ms(), source: "none".into(), approx: true }
}
