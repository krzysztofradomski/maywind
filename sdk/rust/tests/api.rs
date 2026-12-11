// Every call in the API table of sdk/contract.json, through the crate's public API. A missing one doesn't compile;
// test/unit/contract.test.ts checks this file names each of them.

use maywind::{AdAction, Progress, Severity};
use std::time::Duration;

#[test]
fn every_call_in_the_api_table() {
	// Calls before init do nothing.
	maywind::design("too_early", None, None);
	assert!(!maywind::wait_ready(Duration::ZERO));
	assert_eq!(maywind::config("speed", 1.0), 1.0);
	assert_eq!(maywind::install_id(), None);

	let dir = std::env::temp_dir().join(format!("maywind-rs-api-{}", std::process::id()));
	let options = |key: &str| {
		let mut o = maywind::Options::new(key, "1.0.0");
		o.endpoint = "http://127.0.0.1:9".into(); // nothing listens: everything stays queued
		o.data_dir = Some(dir.clone());
		o.previous_keys = vec!["pk_before".into()];
		o
	};
	assert!(maywind::init(options("")).is_err());
	maywind::init(options("pk_api")).expect("starts");
	maywind::init(options("pk_other")).expect("a second init is ignored");
	assert!(
		maywind::wait_ready(Duration::from_secs(10)),
		"a failed download counts as done"
	);

	let mut fields = maywind::Fields::from([
		("hero".into(), maywind::FieldValue::Str("mage".into())),
		("lvl".into(), maywind::FieldValue::Num(3.0)),
		("boss".into(), maywind::FieldValue::Bool(true)),
	]);
	maywind::progress("level-1", Progress::Start, None, Some(&fields));
	maywind::progress("level-1", Progress::Complete, Some(980.0), Some(&fields));
	maywind::design("shop:open", None, Some(&fields));
	maywind::purchase("coin_pack", 1.99, "usd", Some("shop"), Some(&fields));
	maywind::earn("coins", 50.0, Some("level_reward"), Some(&fields));
	maywind::spend("coins", 20.0, None, Some(&fields));
	maywind::ad("level_end", AdAction::Reward, Some("admob"), Some(0.01), Some(&fields));
	maywind::error(
		"Boss fight crashed",
		Severity::Critical,
		Some(&fields),
		Some("Error\r\n\tat spawn\0\rnext\u{2028}last\u{2029}end"),
	);
	fields.insert("hero".into(), maywind::FieldValue::Str("changed".into()));
	maywind::design(
		"refused",
		None,
		Some(&maywind::Fields::from([(
			"bad key".into(),
			maywind::FieldValue::Bool(true),
		)])),
	);
	maywind::error("saved", Severity::Error, None, None);
	maywind::error("empty detail", Severity::Error, None, Some(""));
	maywind::error(
		"/home/alice/game.rs https://game.test/a?token=secret#frag",
		Severity::Error,
		None,
		None,
	);
	let queue: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(dir.join("mw_q")).unwrap()).unwrap();
	let events = queue.as_array().unwrap();
	let with_fields: Vec<_> = events.iter().filter(|e| e.get("fields").is_some()).collect();
	assert_eq!(with_fields.len(), 8);
	for e in with_fields {
		assert_eq!(e["fields"], serde_json::json!({"hero":"mage", "lvl":3.0, "boss":true}));
	}
	assert!(!events.iter().any(|e| e["name"] == "refused"));
	assert!(events.iter().any(|e| e["name"] == "~/game.rs https://game.test/a"));
	assert_eq!(
		events.iter().find(|e| e["name"] == "Boss fight crashed").unwrap()["detail"],
		"Error\n\tat spawn \nnext\nlast\nend"
	);
	for name in ["saved", "empty detail"] {
		assert!(
			events
				.iter()
				.find(|e| e["name"] == name)
				.unwrap()
				.get("detail")
				.is_none()
		);
	}

	// The hook is process-wide; this integration test has its own process and only one test.
	let previous_calls = std::sync::Arc::new(std::sync::atomic::AtomicUsize::new(0));
	let calls = previous_calls.clone();
	let original = std::panic::take_hook();
	std::panic::set_hook(Box::new(move |_| {
		calls.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
	}));
	maywind::capture_panics();
	maywind::capture_panics();
	assert!(std::panic::catch_unwind(|| panic!("caught panic")).is_err());
	assert_eq!(previous_calls.load(std::sync::atomic::Ordering::SeqCst), 1);
	let saved: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(dir.join("mw_q")).unwrap()).unwrap();
	let panics: Vec<_> = saved
		.as_array()
		.unwrap()
		.iter()
		.filter(|e| e["name"] == "caught panic")
		.collect();
	assert_eq!(panics.len(), 1);
	assert_eq!(panics[0]["status"], "critical");
	let stack = panics[0]["detail"].as_str().unwrap();
	assert!(!stack.is_empty() && !stack.contains("disabled backtrace"));
	assert!(stack.chars().count() <= 4000);
	assert!(
		stack
			.lines()
			.next()
			.unwrap()
			.contains("api::every_call_in_the_api_table"),
		"{stack}"
	);
	assert!(!stack.contains("maywind::Core::report_panic"), "{stack}");
	assert!(stack.contains("api::every_call_in_the_api_table"), "{stack}");
	maywind::opt_out(true);
	assert!(std::panic::catch_unwind(|| panic!("opted out panic")).is_err());
	assert_eq!(previous_calls.load(std::sync::atomic::Ordering::SeqCst), 2);
	assert!(!dir.join("mw_q").exists());
	std::panic::set_hook(original);
	maywind::opt_out(false);

	let listener = maywind::on_config(|| {});
	listener.stop();
	assert_eq!(maywind::config("missing", 7), 7);
	assert_eq!(maywind::variant("nothing_running"), None);
	maywind::playable();
	maywind::memory(256.0);
	maywind::frame();
	maywind::pause();
	maywind::resume();
	maywind::flush();
	assert!(!maywind::is_opted_out());
	maywind::opt_out(true);
	assert!(maywind::is_opted_out());
	// The id every batch carries, kept on disk, and the same while opted out.
	let id = maywind::install_id().expect("an install id after init");
	assert_eq!(id.len(), 32);
	assert_eq!(id, std::fs::read_to_string(dir.join("mw_id")).unwrap().trim());
	maywind::opt_out(false);
	maywind::shutdown();
	assert!(dir.join("mw_q").exists(), "what couldn't be sent waits on disk");
	let _ = std::fs::remove_dir_all(dir);
}
