//! Broadcast input: keys and pastes typed in one pane, sent to other panes too.
//!
//! Rex has no broadcast method, so each target gets the same `client.key` /
//! `block.event` paste requests as normal input (see `server::spawn_input`).
//! The targets may not be on screen (another tab), so they don't need an open
//! terminal stream: each gets its own ordered input queue here, created on
//! first use and dropped when broadcasting stops.

use crate::AppState;
use crate::server::{Input, spawn_input};
use serde_json::Value;
use std::collections::HashMap;
use std::sync::Mutex;
use tauri::State;
use tokio::sync::mpsc::UnboundedSender;
use tokio::task::JoinHandle;

#[derive(Default)]
pub struct BroadcastState {
    queues: Mutex<HashMap<String, (UnboundedSender<Input>, JoinHandle<()>)>>,
}

impl BroadcastState {
    fn clear(&self) {
        for (_, (_, task)) in self.queues.lock().unwrap().drain() {
            task.abort();
        }
    }
}

/// Only keys and pastes are mirrored: raw writes are mouse reports and
/// replies that belong to the pane they came from.
fn to_input(item: &Value) -> Option<Input> {
    if let Some(k) = item.get("key") {
        Some(Input::Key(k.clone()))
    } else {
        item.get("paste").and_then(Value::as_str).map(|p| Input::Paste(p.to_string()))
    }
}

/// Send input items (`{"key": {...}}` or `{"paste": "..."}`) to each of
/// `block_ids` in one session, in order per block. Async so it runs on the
/// tokio runtime, which the queues' tasks need (the webview awaits each call
/// before the next, so order holds).
#[tauri::command]
pub async fn rex_broadcast_input(
    state: State<'_, AppState>,
    bc: State<'_, BroadcastState>,
    server: String,
    session_id: String,
    block_ids: Vec<String>,
    items: Vec<Value>,
) -> Result<usize, String> {
    let s = state.server(&server)?;
    let mut queues = bc.queues.lock().unwrap();
    let mut sent = 0;
    for block_id in block_ids {
        let key = format!("{server}/{session_id}/{block_id}");
        let stale = queues.get(&key).is_some_and(|(tx, _)| tx.is_closed());
        if stale {
            queues.remove(&key);
        }
        let (tx, _) = queues
            .entry(key)
            .or_insert_with(|| spawn_input(s.clone(), session_id.clone(), block_id.clone()));
        for item in &items {
            if let Some(input) = to_input(item) {
                if tx.send(input).is_ok() {
                    sent += 1;
                }
            }
        }
    }
    Ok(sent)
}

/// Drop every broadcast queue (broadcasting stopped).
#[tauri::command]
pub fn rex_broadcast_stop(bc: State<'_, BroadcastState>) {
    bc.clear();
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn mirrors_keys_and_pastes_only() {
        assert!(matches!(to_input(&json!({"key": {"key": "a"}})), Some(Input::Key(_))));
        assert!(matches!(to_input(&json!({"paste": "x"})), Some(Input::Paste(ref p)) if p == "x"));
        assert!(to_input(&json!({"write": "\u{1b}[M"})).is_none());
        assert!(to_input(&json!({})).is_none());
    }
}
