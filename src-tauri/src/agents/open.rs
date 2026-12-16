//! Which processes have a file open (the Restart Manager's list; it is only asked, nothing is
//! restarted): Codex keeps its session file open for as long as the session runs.
use std::os::windows::ffi::OsStrExt;
use windows_sys::Win32::System::RestartManager::*;

pub fn pids(file: &std::path::Path) -> Vec<u32> {
    let name: Vec<u16> = file.as_os_str().encode_wide().chain([0]).collect();
    let mut out = vec![];
    unsafe {
        let mut h = 0u32;
        let mut key = [0u16; CCH_RM_SESSION_KEY as usize + 1];
        if RmStartSession(&mut h, 0, key.as_mut_ptr()) != 0 {
            return out;
        }
        let files = [name.as_ptr()];
        if RmRegisterResources(h, 1, files.as_ptr(), 0, std::ptr::null(), 0, std::ptr::null()) == 0 {
            let (mut need, mut n, mut why) = (0u32, 16u32, 0u32);
            let mut list: [RM_PROCESS_INFO; 16] = std::mem::zeroed();
            if RmGetList(h, &mut need, &mut n, list.as_mut_ptr(), (&raw mut why).cast()) == 0 {
                out = list[..n as usize].iter().map(|p| p.Process.dwProcessId).collect();
            }
        }
        RmEndSession(h);
    }
    out
}

#[cfg(test)]
#[test]
fn this_process_has_it_open() {
    let p = std::env::temp_dir().join(format!("r4w-open-{}", std::process::id()));
    let f = std::fs::File::create(&p).unwrap();
    assert_eq!(pids(&p), [std::process::id()]);
    drop(f);
    assert!(pids(&p).is_empty());
    std::fs::remove_file(&p).ok();
}
