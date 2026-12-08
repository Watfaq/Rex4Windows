// No console window on Windows, in debug builds too: self-tests launch the
// debug exe and must not open anything on the desktop. DO NOT REMOVE!!
#![windows_subsystem = "windows"]

fn main() {
    let args: Vec<String> = std::env::args().collect();
    // One SSH agent connection from a WSL terminal (see agent.rs).
    if args.get(1).map(String::as_str) == Some("--agent-stdio") {
        std::process::exit(rex4windows_lib::agent::agent_stdio(args.get(2).map(String::as_str).unwrap_or("")));
    }
    rex4windows_lib::run()
}
