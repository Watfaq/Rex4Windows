//! Test helper for the `e-clients` self-test: a second client that attaches to
//! a session, labels itself, takes every block (session.own_block take) and
//! sizes the terminals 100x30, then stays attached until the session is gone.
//! Point it at a throwaway server with REX_PIPE.
//!
//!   cargo run --example second_client -- <session label> [seconds]

use rex4windows_lib::rex::{control::Control, transport::Endpoint};
use serde_json::{Value, json};
use std::time::{Duration, Instant};

#[tokio::main]
async fn main() -> anyhow::Result<()> {
    let mut args = std::env::args().skip(1);
    let label = args.next().unwrap_or_else(|| "rex4w-test-e-clients".into());
    let secs: u64 = args.next().and_then(|s| s.parse().ok()).unwrap_or(120);
    let deadline = Instant::now() + Duration::from_secs(secs);
    let c = Control::connect(&Endpoint::local(), None, |_ev| {}, |r| eprintln!("control closed: {r}")).await?;
    c.call("client.set_label", json!({"label": "rex4w-test-e-other"})).await?;
    println!("second client {:?}", c.client_id());
    // Lets it call methods on sessions it hasn't attached to yet.
    c.call("session.attach_all", json!({"event_scope": "session"})).await?;

    // Wait for the session and for another client (the app) to attach to it.
    let sid = loop {
        if Instant::now() > deadline {
            anyhow::bail!("no session {label}");
        }
        let list = c.call("session.list", Value::Null).await?;
        let found = list["sessions"]
            .as_array()
            .into_iter()
            .flatten()
            .find(|s| s["label"] == label.as_str())
            .and_then(|s| s["session_id"].as_str().map(String::from));
        if let Some(sid) = found {
            let cl = c.call("session.list_clients", json!({"session_id": sid})).await?;
            if cl["clients"].as_array().is_some_and(|a| !a.is_empty()) {
                break sid;
            }
        }
        tokio::time::sleep(Duration::from_millis(300)).await;
    };
    println!("found {sid}");
    tokio::time::sleep(Duration::from_secs(3)).await;
    c.call("session.attach", json!({"session_id": sid})).await?;
    let owned = c.call("session.own_block", json!({"session_id": sid, "mode": "take"})).await?;
    println!("own_block {owned}");
    for b in owned["blocks"].as_array().into_iter().flatten() {
        if let Some(bid) = b["block_id"].as_str() {
            let r = c.block_call("com.superlogical.terminal.resize", &sid, bid, json!({"columns": 100, "rows": 30})).await;
            println!("resize {bid}: {r:?}");
        }
    }
    // Stay attached until the session ends or time runs out.
    while Instant::now() < deadline {
        tokio::time::sleep(Duration::from_millis(500)).await;
        let list = c.call("session.list", Value::Null).await?;
        if !list["sessions"].as_array().into_iter().flatten().any(|s| s["session_id"] == sid.as_str()) {
            println!("session gone");
            break;
        }
    }
    c.close();
    Ok(())
}
