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

	let dir = std::env::temp_dir().join(format!("maywind-rs-api-{}", std::process::id()));
	let options = |key: &str| maywind::Options {
		key: key.into(),
		version: "1.0.0".into(),
		endpoint: "http://127.0.0.1:9".into(), // nothing listens: everything stays queued
		data_dir: Some(dir.clone()),
		..Default::default()
	};
	assert!(
		maywind::init(maywind::Options {
			key: String::new(),
			..options("")
		})
		.is_err()
	);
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
	maywind::error("Boss fight crashed", Severity::Critical, Some(&fields));
	fields.insert("hero".into(), maywind::FieldValue::Str("changed".into()));
	maywind::design(
		"refused",
		None,
		Some(&maywind::Fields::from([(
			"bad key".into(),
			maywind::FieldValue::Bool(true),
		)])),
	);
	maywind::error("saved", Severity::Error, None);
	let queue: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(dir.join("mw_q")).unwrap()).unwrap();
	let events = queue.as_array().unwrap();
	let with_fields: Vec<_> = events.iter().filter(|e| e.get("fields").is_some()).collect();
	assert_eq!(with_fields.len(), 8);
	for e in with_fields {
		assert_eq!(e["fields"], serde_json::json!({"hero":"mage", "lvl":3.0, "boss":true}));
	}
	assert!(!events.iter().any(|e| e["name"] == "refused"));
	let listener = maywind::on_config(|| {});
	listener.stop();
	assert_eq!(maywind::config("missing", 7), 7);
	assert_eq!(maywind::variant("nothing_running"), None);
	maywind::frame();
	maywind::pause();
	maywind::resume();
	maywind::flush();
	assert!(!maywind::is_opted_out());
	maywind::opt_out(true);
	assert!(maywind::is_opted_out());
	maywind::opt_out(false);
	maywind::shutdown();
	assert!(dir.join("mw_q").exists(), "what couldn't be sent waits on disk");
	let _ = std::fs::remove_dir_all(dir);
}
