//! Published Anthropic API list prices per million tokens, used to estimate
//! what Claude Code usage would cost at API rates (a subscription bills
//! differently, so the UI calls it an estimate). Checked 2026-11.
//!
//! Cache writes cost 1.25x input for the 5-minute TTL and 2x for the 1-hour
//! TTL. Cache reads are 0.1x input except where `read` overrides it.

pub struct Price {
    /// Matched against the model id with `contains`, first match wins, so
    /// more specific ids come first.
    pub id: &'static str,
    pub input: f64,
    pub output: f64,
    /// Cache read $/MTok when it isn't 0.1x input.
    pub read: Option<f64>,
}

const fn p(id: &'static str, input: f64, output: f64, read: Option<f64>) -> Price {
    Price { id, input, output, read }
}

pub const PRICES: &[Price] = &[
    p("fable-5-2", 8.0, 40.0, Some(0.20)),
    p("mythos-5-2", 8.0, 40.0, Some(0.20)),
    p("fable-5-1", 10.0, 50.0, Some(0.25)),
    p("mythos-5-1", 10.0, 50.0, Some(0.25)),
    p("fable-5", 10.0, 50.0, Some(1.00)),
    p("mythos-5", 10.0, 50.0, Some(1.00)),
    p("opus-5-5", 4.0, 20.0, Some(0.20)),
    p("opus-5", 5.0, 25.0, None),
    p("opus-4-8", 5.0, 25.0, None),
    p("opus-4-7", 5.0, 25.0, None),
    p("opus-4-6", 5.0, 25.0, None),
    p("opus-4-5", 5.0, 25.0, None),
    p("opus-4-1", 15.0, 75.0, None),
    p("opus-4", 15.0, 75.0, None),
    p("sonnet-5-5", 2.0, 10.0, Some(0.10)),
    p("sonnet-5", 2.0, 10.0, None),
    p("sonnet-4-6", 3.0, 15.0, None),
    p("sonnet-4-5", 3.0, 15.0, None),
    p("sonnet-4", 3.0, 15.0, None),
    p("3-7-sonnet", 3.0, 15.0, None),
    p("3-5-sonnet", 3.0, 15.0, None),
    p("haiku-5-5", 0.10, 0.50, None),
    p("haiku-4-5", 1.0, 5.0, None),
    p("3-5-haiku", 0.80, 4.0, None),
    p("3-haiku", 0.25, 1.25, None),
    p("3-opus", 15.0, 75.0, None),
];

pub fn price(model: &str) -> Option<&'static Price> {
    let m = model.to_ascii_lowercase();
    PRICES.iter().find(|p| m.contains(p.id))
}

/// Estimated cost in dollars. Unknown models (and Claude Code's `<synthetic>`
/// error messages) cost nothing.
pub fn cost(model: &str, input: u64, output: u64, cache_read: u64, write_5m: u64, write_1h: u64) -> f64 {
    let Some(p) = price(model) else { return 0.0 };
    let read = p.read.unwrap_or(p.input * 0.1);
    (input as f64 * p.input
        + output as f64 * p.output
        + cache_read as f64 * read
        + write_5m as f64 * p.input * 1.25
        + write_1h as f64 * p.input * 2.0)
        / 1_000_000.0
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn matches_specific_first() {
        assert_eq!(price("claude-opus-4-1-20250805").unwrap().input, 15.0);
        assert_eq!(price("claude-opus-4-5-20251101").unwrap().input, 5.0);
        assert_eq!(price("claude-sonnet-5-5").unwrap().read, Some(0.10));
        assert_eq!(price("claude-sonnet-5").unwrap().input, 2.0);
        assert!(price("<synthetic>").is_none());
        // 1M input + 1M output on Opus 5.5 = 4 + 20
        assert!((cost("claude-opus-5-5", 1_000_000, 1_000_000, 0, 0, 0) - 24.0).abs() < 1e-9);
        assert!((cost("claude-sonnet-4-5", 0, 0, 1_000_000, 1_000_000, 1_000_000) - (0.3 + 3.75 + 6.0)).abs() < 1e-9);
    }
}
