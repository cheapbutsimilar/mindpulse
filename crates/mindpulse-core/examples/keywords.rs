//! Print what the keyword heuristics extract from the demo script.
//! Used to tune the stopword list.
//!
//! ```text
//! cargo run -p mindpulse-core --example keywords
//! ```

use mindpulse_core::stt::SimulatedMeeting;
use mindpulse_core::text::extract_keywords;

fn main() {
    let mut counts = std::collections::BTreeMap::<String, usize>::new();
    for chunk in SimulatedMeeting::default().schedule() {
        for keyword in extract_keywords(&chunk.text) {
            *counts.entry(keyword).or_default() += 1;
        }
    }
    let mut sorted: Vec<_> = counts.into_iter().collect();
    sorted.sort_by(|a, b| b.1.cmp(&a.1).then(a.0.cmp(&b.0)));
    for (keyword, count) in sorted {
        println!("{count:>3}  {keyword}");
    }
}
