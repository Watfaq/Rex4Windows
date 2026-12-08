//! Check how client.key input reaches a terminal: plain keys, shift, enter,
//! and composed (IME) text on an `unidentified` key.
//!
//!   cargo run --example keys

use rex4windows_lib::rex::{control::Control, transport::Endpoint};
use serde_json::{Value, json};
use std::time::Duration;

fn key(code: &str, mods: &str, text: &str, cp: u32) -> Value {
    json!({"key": code, "mods": mods, "consumed_mods": if text.chars().any(|c| c.is_uppercase()) { "shift" } else { "" },
           "text": text, "unshifted_codepoint": cp, "composing": false, "action": "press"})
}

#[tokio::main]
async fn main() -> anyhow::Result<()> {
    let c = Control::connect(&Endpoint::local(), None, |_| {}, |_| {}).await?;
    let created = c
        .call("session.create", json!({"label": "rex4windows-keys",
            "initial_windows": [{"layout": {"block": {"flavor": "com.superlogical.terminal.shell"}}}]}))
        .await?;
    let sid = created["session_id"].as_str().unwrap().to_string();
    let bid = created["initial_windows"][0]["block_ids"][0].as_str().unwrap().to_string();
    let r = async {
        c.call("session.attach", json!({"session_id": sid})).await?;
        tokio::time::sleep(Duration::from_millis(2500)).await;
        let mut keys = vec![];
        for ch in "echo ".chars() {
            let code = if ch == ' ' { "space".to_string() } else { format!("key_{ch}") };
            keys.push(key(&code, "", &ch.to_string(), ch as u32));
        }
        keys.push(key("key_k", "shift", "K", 'k' as u32));
        keys.push(key("unidentified", "", "中文", 0));
        keys.push(key("enter", "", "", 0));
        for k in keys {
            let h = c.call("client.key", json!({"session_id": sid, "block_id": bid, "key": k})).await?;
            if h["handled"] == true { println!("handled by Lua: {k}"); }
        }
        // block.event paste
        c.call("block.event", json!({"session_id": sid, "block_id": bid,
            "event": {"type": "paste", "payload": {"text": "echo pasted"}}})).await?;
        c.call("client.key", json!({"session_id": sid, "block_id": bid, "key": key("enter", "", "", 0)})).await?;
        tokio::time::sleep(Duration::from_millis(1500)).await;
        let f = c.block_call("com.superlogical.terminal.format", &sid, &bid, json!({"format": "text", "trim": true})).await?;
        println!("{}", f["content"].as_str().unwrap_or("").trim_end());
        anyhow::Ok(())
    }
    .await;
    c.call("session.destroy", json!({"session_id": sid})).await?;
    r
}
