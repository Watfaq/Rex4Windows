//! Helper processes (ssh port forwards, WSL bridges, `rex forward`, `rex cp`) must not
//! outlive the app, even when it is killed rather than closed: `kill_on_drop` only
//! runs on a clean exit. Each helper is put in one Job Object that kills its members
//! when its last handle closes, which Windows does when this process dies, however
//! it dies. Only helpers join the job, so a browser or Explorer window the app opens
//! is not affected.

#[cfg(windows)]
mod imp {
    use std::mem::{size_of, zeroed};
    use std::sync::OnceLock;
    use windows_sys::Win32::System::JobObjects::{
        AssignProcessToJobObject, CreateJobObjectW, JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
        JOBOBJECT_EXTENDED_LIMIT_INFORMATION, JobObjectExtendedLimitInformation, SetInformationJobObject,
    };

    struct Job(isize);
    static JOB: OnceLock<Option<Job>> = OnceLock::new();

    fn job() -> Option<isize> {
        JOB.get_or_init(|| unsafe {
            let h = CreateJobObjectW(std::ptr::null(), std::ptr::null());
            if h.is_null() {
                return None;
            }
            let mut info: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = zeroed();
            info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
            let ok = SetInformationJobObject(
                h,
                JobObjectExtendedLimitInformation,
                &info as *const _ as *const _,
                size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
            );
            // The handle is never closed: it must live as long as the process.
            (ok != 0).then_some(Job(h as isize))
        })
        .as_ref()
        .map(|j| j.0)
    }

    /// Make `child` die with the app.
    pub fn adopt(child: &tokio::process::Child) {
        if let (Some(job), Some(h)) = (job(), child.raw_handle()) {
            unsafe {
                AssignProcessToJobObject(job as _, h as _);
            }
        }
    }
}

#[cfg(windows)]
pub use imp::adopt;

#[cfg(not(windows))]
pub fn adopt(_child: &tokio::process::Child) {}
