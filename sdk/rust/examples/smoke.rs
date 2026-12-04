// A game's whole life in a few lines, for test/e2e/native.test.ts: it sends to the Maywind at MAYWIND_ENDPOINT with
// the key MAYWIND_KEY, keeping its files in MAYWIND_DIR, and prints the variant it got.

use maywind::{AdAction, Progress, Severity};
use std::time::Duration;

fn main() {
	let env = |k: &str| std::env::var(k).unwrap_or_else(|_| panic!("{k} is not set"));
	maywind::init(maywind::Options {
		key: env("MAYWIND_KEY"),
		version: "2.0.0-rust".into(),
		endpoint: env("MAYWIND_ENDPOINT"),
		data_dir: Some(env("MAYWIND_DIR").into()),
		..Default::default()
	})
	.expect("starts");
	maywind::wait_ready(Duration::from_secs(10));
	maywind::progress("level-1", Progress::Complete, Some(980.0), None);
	maywind::design("smoke:rust", None, None);
	maywind::purchase("coin_pack", 1.99, "USD", Some("shop"), None);
	maywind::earn("coins", 50.0, Some("level_reward"), None);
	maywind::spend("coins", 20.0, Some("powerup"), None);
	maywind::ad("level_end", AdAction::Show, Some("admob"), Some(0.01), None);
	maywind::error("Smoke test error", Severity::Warning, None, None);
	println!("variant={}", maywind::variant("smoke_test").unwrap_or_default());
	println!("speed={}", maywind::config("speed", 0.0));
	maywind::shutdown();
}
