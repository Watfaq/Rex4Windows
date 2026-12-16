//! Published API list prices per million tokens, used to estimate what Claude
//! Code and Codex usage would cost at API rates (a subscription bills
//! differently, so the UI calls it an estimate).
//!  - Anthropic, checked 2026-11. Cache writes cost 1.25x input for the
//!    5-minute TTL and 2x for the 1-hour TTL.
//!  - OpenAI, checked 2026-12-15 (developers.openai.com/api/docs/pricing, the
//!    Standard rates; Codex's fast mode costs more). Cache writes 1.25x input.
//!    A request of more than 272,000 input tokens costs 2x for input and
//!    cache, 1.5x for output.
//!
//! Cache reads are 0.1x input except where `read` overrides it.

pub struct Price {
    /// Matched against the model id with `contains`, first match wins, so
    /// more specific ids come first. OpenAI's are whole ids (a `-mini` or
    /// `-pro` has another price), a date behind them aside.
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
    p("gpt-6.3-astra", 8.0, 40.0, Some(0.40)),
    p("gpt-6.2-astra", 8.0, 40.0, Some(0.40)),
    p("gpt-6.2-sol", 2.0, 10.0, Some(0.10)),
    p("gpt-6.1-sol", 2.0, 10.0, Some(0.10)),
    p("gpt-6.1-terra", 1.0, 5.0, Some(0.05)),
    p("gpt-6-astra", 10.0, 50.0, None),
    p("gpt-6-sol", 2.0, 10.0, None),
    p("gpt-6-luna", 0.10, 0.50, None),
    p("gpt-5.6-sol", 5.0, 30.0, None),
    p("gpt-5.6-terra", 2.0, 12.0, None),
    p("gpt-5.6-luna", 0.20, 1.20, None),
    p("gpt-5.5", 5.0, 30.0, None),
    p("gpt-5.4", 2.5, 15.0, None),
];

/// Input tokens of one request above which OpenAI's long-context rates apply.
pub const OPENAI_LONG: u64 = 272_000;

pub fn price(model: &str) -> Option<&'static Price> {
    let m = model.to_ascii_lowercase();
    PRICES.iter().find(|p| match m.strip_prefix(p.id) {
        Some(rest) if p.id.starts_with("gpt-") => rest.is_empty() || rest.starts_with("-20"),
        _ => !p.id.starts_with("gpt-") && m.contains(p.id),
    })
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

/// The same for OpenAI's models, of requests all above (`long`) or below the long-context limit.
/// `input` without what was read from or written to the cache.
pub fn cost_openai(model: &str, input: u64, output: u64, cache_read: u64, cache_write: u64, long: bool) -> f64 {
    let x = if long { 2 } else { 1 };
    cost(model, input * x, 0, cache_read * x, cache_write * x, 0) + cost(model, 0, output, 0, 0, 0) * if long { 1.5 } else { 1.0 }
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

    #[test]
    fn openai() {
        assert_eq!(price("gpt-6.3-astra").unwrap().input, 8.0);
        assert_eq!(price("gpt-5.5-2026-04-01").unwrap().input, 5.0);
        // Not sold under these names here: no price rather than another model's.
        assert!(price("gpt-5.5-mini").is_none() && price("gpt-7").is_none() && price("my-gpt-5.5").is_none());
        let m = 1_000_000;
        assert!((cost_openai("gpt-6.3-astra", m, m, m, m, false) - (8.0 + 40.0 + 0.4 + 10.0)).abs() < 1e-9);
        assert!((cost_openai("gpt-6.3-astra", m, m, m, m, true) - (16.0 + 60.0 + 0.8 + 20.0)).abs() < 1e-9);
        assert!((cost_openai("gpt-6-luna", m, 0, m, 0, false) - 0.11).abs() < 1e-9);
    }
}
