//! Test helper for the `e-size` self-test: a second client that behaves like Rex on a phone.
//! It waits for the session, then does what the test writes into the session's label:
//! `<label> <n> take 50x20` (attach, own every block, size them), `<label> <n> leave` (detach).
//! Point it at a throwaway server with REX_PIPE.
//!
//!   cargo run --example phone_client -- <session label> [seconds]

use rex4windows_lib::rex::{control::Control, transport::Endpoint};
use serde_json::{Value, json};
use std::time::{Duration, Instant};

#[tokio::main]
async fn main() -> anyhow::Result<()> {
    let mut args = std::env::args().skip(1);
    let label = args.next().unwrap_or_else(|| "rex4w-test-e-size".into());
    let secs: u64 = args.next().and_then(|s| s.parse().ok()).unwrap_or(180);
    let deadline = Instant::now() + Duration::from_secs(secs);
    let c = Control::connect(&Endpoint::local(), None, |_ev| {}, |r| eprintln!("control closed: {r}")).await?;
    c.call("client.set_label", json!({"label": "rex4w-test-e-phone"})).await?;
    let mut last = String::new();
    while Instant::now() < deadline {
        tokio::time::sleep(Duration::from_millis(100)).await;
        let list = c.call("session.list", Value::Null).await?;
        let found = list["sessions"].as_array().into_iter().flatten().find_map(|s| {
            let cmd = s["label"].as_str()?.strip_prefix(label.as_str())?.trim().to_string();
            Some((s["session_id"].as_str()?.to_string(), cmd))
        });
        let Some((sid, cmd)) = found else { continue };
        if cmd.is_empty() || cmd == last {
            continue;
        }
        println!("{cmd}");
        let words: Vec<&str> = cmd.split(' ').collect();
        match words[1..] {
            ["take", size] => {
                let (cols, rows) = size.split_once('x').unwrap_or(("50", "20"));
                let args = json!({"columns": cols.parse::<u32>()?, "rows": rows.parse::<u32>()?});
                c.call("session.attach", json!({"session_id": sid})).await?;
                let owned = c.call("session.own_block", json!({"session_id": sid, "mode": "take"})).await?;
                for b in owned["blocks"].as_array().into_iter().flatten() {
                    if let Some(bid) = b["block_id"].as_str() {
                        c.block_call("com.superlogical.terminal.resize", &sid, bid, args.clone()).await?;
                    }
                }
            }
            ["leave"] => {
                c.call("session.detach", json!({"session_id": sid})).await?;
            }
            _ => eprintln!("unknown: {cmd}"),
        }
        last = cmd;
    }
    c.close();
    Ok(())
}
