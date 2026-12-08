//! Headless end-to-end check against the local Rex server:
//! creates a throwaway session, streams its terminal, types a command,
//! prints what came back, and destroys the session.
//!
//!   cargo run --example probe

use rex4windows_lib::rex::{control::Control, data, transport::Endpoint};
use serde_json::{Value, json};
use std::time::Duration;
use tokio::sync::mpsc;

#[tokio::main]
async fn main() -> anyhow::Result<()> {
    let c = Control::connect(&Endpoint::local(), None, |_ev| {}, |r| eprintln!("control closed: {r}")).await?;
    println!("connected, api revision {}", c.welcome["api_revision"]);
    println!("version: {}", c.call("server.version", Value::Null).await?["rex_version"]);

    let created = c
        .call(
            "session.create",
            json!({"label": "rex4windows-probe",
                   "initial_windows": [{"layout": {"block": {"flavor": "com.superlogical.terminal.shell"}}}]}),
        )
        .await?;
    let sid = created["session_id"].as_str().unwrap().to_string();
    let bid = created["initial_windows"][0]["block_ids"][0].as_str().unwrap().to_string();
    println!("created {sid} / {bid}");

    let result = async {
        c.call("session.attach", json!({"session_id": sid})).await?;
        c.call("session.own_block", json!({"session_id": sid, "block_ids": [bid], "mode": "take"})).await?;
        c.block_call("com.superlogical.terminal.resize", &sid, &bid, json!({"columns": 100, "rows": 30}))
            .await?;
        let t = c
            .call(
                "data.connect",
                json!({"session_id": sid, "block_id": bid, "data_ref_id": "terminal",
                       "subprotocol": data::TERMINAL_SUBPROTOCOL}),
            )
            .await?;
        let ticket = t["ticket"].as_str().unwrap().to_string();
        let (tx, mut rx) = mpsc::unbounded_channel();
        let task = tokio::spawn(data::run_terminal(Endpoint::local(), ticket, tx, Default::default()));

        let typed = async {
            if let Some(r) = std::env::var("RESIZE_AT_MS").ok().and_then(|v| v.parse::<u64>().ok()) {
                tokio::time::sleep(Duration::from_millis(r)).await;
                c.block_call("com.superlogical.terminal.resize", &sid, &bid, json!({"columns": 110, "rows": 45})).await?;
            }
            let ms = std::env::var("TYPE_DELAY_MS").ok().and_then(|v| v.parse().ok()).unwrap_or(1500);
            tokio::time::sleep(Duration::from_millis(ms)).await;
            c.block_call("com.superlogical.terminal.write", &sid, &bid, json!({"data": "echo rex4windows-ok\r"}))
                .await
        };
        let collect = async {
            let mut out = Vec::new();
            let deadline = tokio::time::sleep(Duration::from_secs(3));
            tokio::pin!(deadline);
            loop {
                tokio::select! {
                    _ = &mut deadline => break,
                    ev = rx.recv() => match ev {
                        Some(data::DataEvent::SnapshotSkipped(n)) => {
                            println!("snapshot skipped: {n} bytes");
                            let f = c.block_call("com.superlogical.terminal.format", &sid, &bid,
                                rex4windows_lib::initial_screen_args()).await?;
                            out.extend_from_slice(b"\x1bc");
                            out.extend_from_slice(f["content"].as_str().unwrap_or("").as_bytes());
                            println!("format at {} bytes", out.len());
                        }
                        Some(data::DataEvent::Output(b)) => out.extend(b),
                        Some(data::DataEvent::Rex(v)) => println!("rex message: {v}"),
                        Some(data::DataEvent::Closed(r)) => { println!("closed: {r}"); break }
                        Some(other) => println!("{other:?}"),
                        None => break,
                    }
                }
            }
            anyhow::Ok(out)
        };
        let (typed, out) = tokio::join!(typed, collect);
        typed?;
        let out = out?;
        task.abort();
        if let Some(p) = std::env::args().nth(1) { std::fs::write(p, &out)?; }
        println!("live output bytes: {}, contains echo: {}", out.len(),
            String::from_utf8_lossy(&out).contains("rex4windows-ok"));

        let f = c
            .block_call("com.superlogical.terminal.format", &sid, &bid,
                json!({"format": "vt", "extra_cursor": true, "extra_modes": true}))
            .await?;
        let content = f["content"].as_str().unwrap_or("");
        println!("format vt: {} bytes: {}", content.len(), content.escape_debug().to_string().chars().take(400).collect::<String>());
        anyhow::Ok(())
    }
    .await;

    let d = c.call("session.destroy", json!({"session_id": sid})).await;
    println!("destroyed test session: {}", d.is_ok());
    result
}
