// The crate against sdk/contract.json (written from the TS SDK), then its behaviour against a fake server: what it
// sends, keeps, retries, drops and remembers.

use super::*;
use std::io::{BufRead, BufReader, Read, Write};
use std::net::TcpListener;
use std::sync::atomic::{AtomicU32, Ordering};

fn contract() -> Value {
	let path = Path::new(env!("CARGO_MANIFEST_DIR")).join("../contract.json");
	serde_json::from_str(&fs::read_to_string(path).expect("sdk/contract.json")).expect("valid JSON")
}

fn strings(v: &Value) -> Vec<&str> {
	v.as_array()
		.expect("a list")
		.iter()
		.map(|x| x.as_str().expect("a string"))
		.collect()
}

// SDK_ID of sdk/wire.ts, without a regex crate: the SDK's name, a slash, and 1-20 of letters, digits and . + -
fn is_sdk_id(id: &str) -> bool {
	let Some((name, version)) = id.split_once('/') else {
		return false;
	};
	["ts", "rust", "swift", "godot", "cpp"].contains(&name)
		&& (1..=20).contains(&version.len())
		&& version
			.bytes()
			.all(|b| b.is_ascii_alphanumeric() || b".+-".contains(&b))
}

#[test]
fn sdk_ids_agree_with_the_contract() {
	let c = contract();
	assert!(!c["sdkId"]["cases"].as_array().unwrap().is_empty());
	for case in c["sdkId"]["cases"].as_array().unwrap() {
		let input = case["input"].as_str().unwrap();
		assert_eq!(is_sdk_id(input), case["expect"].as_bool().unwrap(), "{input}");
	}
	assert!(is_sdk_id(SDK_ID), "{SDK_ID}");
}

// --- the contract

#[test]
fn the_constants_are_the_contracts() {
	let c = contract();
	assert_eq!(c["paths"]["events"], EVENTS_PATH);
	assert_eq!(c["paths"]["config"], CONFIG_PATH);
	assert_eq!(c["maxEvents"], MAX_EVENTS);
	assert_eq!(c["maxQueue"], MAX_QUEUE);
	assert_eq!(c["maxBatchBytes"], MAX_BATCH_BYTES);
	assert_eq!(c["maxQueueBytes"], MAX_QUEUE_BYTES);
	assert_eq!(c["maxMessage"], MAX_MESSAGE);
	assert_eq!(c["maxDetail"], MAX_DETAIL);
	assert_eq!(c["maxFields"], MAX_FIELDS);
	assert_eq!(c["maxFieldText"], MAX_FIELD_TEXT);
	assert_eq!(c["flushIntervalMs"], FLUSH_INTERVAL.as_millis() as u64);
	assert_eq!(c["newSessionAfterMs"], NEW_SESSION_AFTER_MS);
	assert_eq!(c["retryMaxMs"], RETRY_MAX.as_millis() as u64);
	assert_eq!(strings(&c["eventTypes"]), EVENT_TYPES);
	assert_eq!(strings(&c["named"]), NAMED);
	let status = c["status"].as_object().expect("statuses");
	assert_eq!(status.len(), STATUS.len());
	for (kind, allowed) in STATUS {
		assert_eq!(strings(&status[kind]), allowed, "{kind}");
	}
	let storage = &c["storage"];
	assert_eq!(
		[
			&storage["queue"],
			&storage["install"],
			&storage["optOut"],
			&storage["config"],
			&storage["ab"]
		],
		[QUEUE_FILE, INSTALL_FILE, OPT_OUT_FILE, CONFIG_FILE, AB_FILE]
	);
	assert!(storage.get("seq").is_none() && c.get("seqStart").is_none());
	assert_eq!(c["seqRule"], "0 at the start of a session, +1 per event");
	assert!(strings(&c["platforms"]).contains(&PLATFORM), "{PLATFORM} is a platform");
	assert!(strings(&c["runtimes"]).contains(&RUNTIME));
}

#[test]
fn field_text_is_cut_to_the_contract_limit_without_changing_the_caller() {
	let limit = contract()["maxFieldText"].as_u64().unwrap() as usize;
	for text in ["x".repeat(limit + 1), "😀".repeat(limit + 1)] {
		let fields = Fields::from([("text".into(), FieldValue::Str(text.clone()))]);
		let e = Event::new("design").name("pick").fields(Some(&fields));
		let json = serde_json::to_value(e).unwrap();
		assert_eq!(json["fields"]["text"], text.chars().take(limit).collect::<String>());
		assert_eq!(fields["text"], FieldValue::Str(text));
	}
}

#[test]
fn absent_and_empty_fields_are_omitted() {
	for fields in [None, Some(Fields::new())] {
		let e = Event::new("design").name("pick").fields(fields.as_ref());
		assert!(serde_json::to_value(e).unwrap().get("fields").is_none());
	}
}

#[test]
fn it_judges_every_event_as_the_ts_sdk_does() {
	let c = contract();
	let cases = c["problem"].as_array().expect("cases");
	assert!(cases.len() >= 30);
	for case in cases {
		// The typed API cannot construct null, arrays or nested field values. Check that the
		// same field deserializer refuses those contract cases, then judge representable events.
		let mut raw = case["event"].clone();
		let fields = raw.as_object_mut().unwrap().remove("fields");
		let detail = raw.as_object_mut().unwrap().remove("detail");
		// A number that is not a whole, non-negative one (-1, 1.5, "1", null) has no place in the typed event.
		let n = raw.as_object_mut().unwrap().remove("n");
		let bad_n = n.as_ref().is_some_and(|n| n.as_u64().is_none());
		let mut e: Event = serde_json::from_value(raw).expect("an event");
		e.n = n.and_then(|n| n.as_u64());
		let got = if bad_n {
			Some("bad n")
		} else {
			match detail.map(serde_json::from_value::<String>).transpose() {
				Err(_) => Some(if e.kind == "error" {
					"bad detail"
				} else {
					"detail is only for errors"
				}),
				Ok(detail) => {
					e.detail = detail;
					match fields.map(serde_json::from_value::<Fields>).transpose() {
						Ok(fields) => {
							e.fields = fields;
							problem(&e)
						}
						Err(_) => Some("bad field value"),
					}
				}
			}
		};
		assert_eq!(got, case["expect"].as_str(), "{}", case["event"]);
	}
	// What JSON can't carry.
	for v in [f64::NAN, f64::INFINITY, f64::NEG_INFINITY] {
		assert_eq!(
			problem(&Event::new("design").name("x").value(Some(v))),
			Some("bad value")
		);
	}
	assert_eq!(
		problem(&Event::new("error").name("\u{feff}\u{2028}")),
		Some("bad error message")
	);
}

#[test]
fn it_picks_the_variant_the_ts_sdk_picks() {
	for case in contract()["assign"].as_array().expect("cases") {
		let exp: Experiment = serde_json::from_value(case["experiment"].clone()).expect("an experiment");
		let got = variant_for(case["install"].as_str().expect("install"), &exp).map(|v| v.name.as_str());
		assert_eq!(got, case["expect"].as_str(), "{case}");
	}
}

#[test]
fn it_splits_a_queue_into_the_batches_the_ts_sdk_sends() {
	for case in contract()["batches"].as_array().expect("cases") {
		let mut queue: Vec<(String, String, usize)> = Vec::new();
		for run in case["queue"].as_array().expect("runs") {
			let (s, v, n, bytes) = (
				run[0].as_str().unwrap(),
				run[1].as_str().unwrap(),
				run[2].as_u64().unwrap(),
				run[3].as_u64().unwrap() as usize,
			);
			queue.extend((0..n).map(|_| (s.to_string(), v.to_string(), bytes)));
		}
		let overhead = case["overhead"].as_u64().unwrap() as usize;
		let mut sizes = Vec::new();
		let mut rest: Vec<(&str, &str, usize)> = queue.iter().map(|(s, v, b)| (s.as_str(), v.as_str(), *b)).collect();
		while !rest.is_empty() {
			let n = leading_run(&rest, overhead);
			sizes.push(n as u64);
			rest.drain(..n);
		}
		let expect: Vec<u64> = case["expect"]
			.as_array()
			.unwrap()
			.iter()
			.map(|x| x.as_u64().unwrap())
			.collect();
		assert_eq!(sizes, expect, "{}", case["queue"]);
	}
}

#[test]
fn it_trims_the_saved_queue_as_the_ts_sdk_does() {
	let cases = contract()["queueOverflow"].as_array().expect("cases").clone();
	assert!(cases.len() >= 5);
	for case in cases {
		let bytes: Vec<usize> = case["queue"]
			.as_array()
			.unwrap()
			.iter()
			.flat_map(|run| std::iter::repeat_n(run[1].as_u64().unwrap() as usize, run[0].as_u64().unwrap() as usize))
			.collect();
		assert_eq!(
			queue_overflow(&bytes) as u64,
			case["expect"].as_u64().unwrap(),
			"{}",
			case["queue"]
		);
	}
}

// --- a fake Maywind

#[derive(Clone, Debug)]
struct Hit {
	path: String,
	body: Value,
}

struct Fake {
	endpoint: String,
	hits: Arc<Mutex<Vec<Hit>>>,
	status: Arc<Mutex<u16>>,
	config: Arc<Mutex<String>>,
}

impl Fake {
	fn new() -> Self {
		let listener = TcpListener::bind("127.0.0.1:0").expect("a port");
		let endpoint = format!("http://{}", listener.local_addr().unwrap());
		let hits = Arc::new(Mutex::new(Vec::new()));
		let status = Arc::new(Mutex::new(204));
		let config = Arc::new(Mutex::new(r#"{"v":0,"values":{},"experiments":[]}"#.to_string()));
		let (h, s, c) = (Arc::clone(&hits), Arc::clone(&status), Arc::clone(&config));
		thread::spawn(move || {
			for stream in listener.incoming().flatten() {
				let mut reader = BufReader::new(stream);
				let mut line = String::new();
				if reader.read_line(&mut line).is_err() {
					continue;
				}
				let path = line.split(' ').nth(1).unwrap_or("").to_string();
				let mut length = 0;
				loop {
					let mut header = String::new();
					if reader.read_line(&mut header).unwrap_or(0) == 0 || header == "\r\n" {
						break;
					}
					if let Some(v) = header.to_ascii_lowercase().strip_prefix("content-length:") {
						length = v.trim().parse().unwrap_or(0);
					}
				}
				let mut body = vec![0; length];
				let _ = reader.read_exact(&mut body);
				let (code, reply) = if path.starts_with(CONFIG_PATH) {
					lock(&h).push(Hit {
						path: path.clone(),
						body: Value::Null,
					});
					(200, lock(&c).clone())
				} else {
					let body = serde_json::from_slice(&body).unwrap_or(Value::Null);
					lock(&h).push(Hit {
						path: path.clone(),
						body,
					});
					let code = *lock(&s);
					(
						code,
						if code == 204 {
							String::new()
						} else {
							r#"{"error":"bad key"}"#.into()
						},
					)
				};
				let mut stream = reader.into_inner();
				let _ = write!(
					stream,
					"HTTP/1.1 {code} X\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{reply}",
					reply.len()
				);
			}
		});
		Self {
			endpoint,
			hits,
			status,
			config,
		}
	}

	fn posts(&self) -> Vec<Value> {
		lock(&self.hits)
			.iter()
			.filter(|h| h.path.split('?').next() == Some(EVENTS_PATH))
			.map(|h| h.body.clone())
			.collect()
	}

	/// The query of every request to `path`, in order.
	fn queries(&self, path: &str) -> Vec<String> {
		lock(&self.hits)
			.iter()
			.filter(|h| h.path.split('?').next() == Some(path))
			.map(|h| h.path.split_once('?').map_or(String::new(), |(_, q)| q.to_string()))
			.collect()
	}

	fn sent(&self) -> Vec<(String, Option<String>)> {
		self.posts()
			.iter()
			.flat_map(|b| b["events"].as_array().cloned().unwrap_or_default())
			.map(|e| {
				(
					e["type"].as_str().unwrap().to_string(),
					e["name"].as_str().map(Into::into),
				)
			})
			.collect()
	}
}

fn temp_dir() -> PathBuf {
	static N: AtomicU32 = AtomicU32::new(0);
	let dir = std::env::temp_dir().join(format!(
		"maywind-rs-{}-{}",
		std::process::id(),
		N.fetch_add(1, Ordering::SeqCst)
	));
	let _ = fs::remove_dir_all(&dir);
	dir
}

/// An SDK with no sending thread: the test sends when it wants to.
fn open(fake: &Fake, dir: &Path) -> Core {
	Core::open(Options {
		key: "pk_test".into(),
		version: "1.2.3".into(),
		endpoint: format!("{}/", fake.endpoint),
		data_dir: Some(dir.to_path_buf()),
		..Options::default()
	})
	.expect("starts")
}

fn kinds(core: &Core) -> Vec<String> {
	lock(&core.state).queue.iter().map(|q| q.e.kind.clone()).collect()
}

#[test]
fn every_kind_of_event_is_sent_in_one_batch_with_where_it_ran() {
	let fake = Fake::new();
	let dir = temp_dir();
	let core = open(&fake, &dir);
	core.push(
		Event::new("progress")
			.name("level-1")
			.status("complete")
			.value(Some(120.0)),
	);
	core.push(Event::new("design").name("shop:open"));
	core.flush(REQUEST_WAIT);
	let posts = fake.posts();
	assert_eq!(posts.len(), 1);
	let b = &posts[0];
	assert_eq!(b["key"], "pk_test");
	assert_eq!(b["version"], "1.2.3");
	assert_eq!(b["platform"], PLATFORM);
	assert_eq!(b["runtime"], "app");
	assert_eq!(b["sdk"], concat!("rust/", env!("CARGO_PKG_VERSION")));
	assert!(is_sdk_id(b["sdk"].as_str().unwrap()), "the id matches SDK_ID");
	assert_eq!(b["install"].as_str().unwrap().len(), 32);
	assert_eq!(b["install"].as_str(), read_file(&dir.join(INSTALL_FILE)).as_deref());
	assert_eq!(
		fake.sent(),
		[
			("session_start".into(), None),
			("progress".into(), Some("level-1".into())),
			("design".into(), Some("shop:open".into()))
		]
	);
	let e = &b["events"][1];
	assert!(
		e.get("s").is_none() && e.get("v").is_none(),
		"the queue's own fields stay home"
	);
	assert!(e["ts"].as_u64().unwrap() > 1_700_000_000_000);
	assert!(lock(&core.state).queue.is_empty());
	assert_eq!(read_file(&dir.join(QUEUE_FILE)).as_deref(), Some("[]"));
}

#[test]
fn queries_agree_with_the_contract() {
	let c = contract();
	assert_eq!(c["legacyBodyBytes"], 65_536);
	assert!(!c["configQuery"].as_array().unwrap().is_empty());
	for case in c["configQuery"].as_array().unwrap() {
		let s = |k: &str| case[k].as_str().unwrap();
		let got = config_query(s("key"), s("install"), s("platform"), s("runtime"), s("version"));
		assert_eq!(got, s("expect"));
	}
	assert!(!c["eventQuery"].as_array().unwrap().is_empty());
	for case in c["eventQuery"].as_array().unwrap() {
		assert_eq!(
			event_query(case["key"].as_str().unwrap()),
			case["expect"].as_str().unwrap()
		);
	}
}

#[test]
fn the_config_request_says_who_is_asking_and_events_carry_the_key_in_the_url() {
	let fake = Fake::new();
	let dir = temp_dir();
	let core = open(&fake, &dir);
	core.load_config();
	let install = core.install.clone();
	assert_eq!(
		fake.queries(CONFIG_PATH),
		[config_query("pk_test", &install, PLATFORM, RUNTIME, "1.2.3")]
	);
	core.push(Event::new("design").name("x"));
	core.flush(REQUEST_WAIT);
	assert_eq!(fake.queries(EVENTS_PATH), [event_query("pk_test")]);
	assert_eq!(event_query("pk_test"), "k=pk_test");
}

fn queued_ns(core: &Core) -> Vec<u64> {
	lock(&core.state)
		.queue
		.iter()
		.map(|q| q.e.n.expect("a number"))
		.collect()
}

#[test]
fn n_starts_at_0_in_a_session_grows_by_one_and_queued_events_keep_theirs_across_a_restart() {
	let fake = Fake::new();
	*lock(&fake.status) = 503;
	let dir = temp_dir();
	let core = open(&fake, &dir);
	core.push(Event::new("design").name("a"));
	core.push(Event::new("design").name("b"));
	assert_eq!(queued_ns(&core), [0, 1, 2]);
	core.flush(REQUEST_WAIT);
	core.save();
	drop(core);
	assert!(!dir.join("mw_n").exists(), "no counter is kept between launches");
	let again = open(&fake, &dir); // a restart: the queue is kept, the session is new and counts from 0
	again.push(Event::new("design").name("c"));
	assert_eq!(queued_ns(&again), [0, 1, 2, 0, 1]);
	again.flush(REQUEST_WAIT);
	let ns: Vec<u64> = fake
		.posts()
		.iter()
		.flat_map(|b| b["events"].as_array().cloned().unwrap_or_default())
		.map(|e| e["n"].as_u64().expect("n is sent"))
		.collect();
	assert!(ns.starts_with(&[0, 1, 2]), "a resent batch carries the same numbers");
}

#[test]
fn n_restarts_at_0_in_a_session_started_after_a_break() {
	let fake = Fake::new();
	let core = open(&fake, &temp_dir());
	core.push(Event::new("design").name("a"));
	{
		let mut st = lock(&core.state);
		core.start_session(&mut st);
	}
	assert_eq!(queued_ns(&core), [0, 1, 0]);
}

#[test]
fn an_event_the_server_would_refuse_is_dropped_before_it_is_queued() {
	let fake = Fake::new();
	let core = open(&fake, &temp_dir());
	core.push(Event::new("resource").name("coins").status("source").value(Some(0.0)));
	core.push(Event::new("design").name("bad name!"));
	core.push(Event::new("design").name("x").value(Some(f64::NAN)));
	assert_eq!(kinds(&core), ["session_start"]);
}

#[test]
fn offline_or_busy_keeps_the_queue_for_the_next_launch_and_a_refusal_drops_it() {
	let fake = Fake::new();
	let dir = temp_dir();
	*lock(&fake.status) = 503;
	let core = open(&fake, &dir);
	core.push(Event::new("design").name("kept"));
	core.flush(REQUEST_WAIT);
	core.save();
	assert_eq!(kinds(&core).len(), 2, "kept after a 503");
	drop(core);

	*lock(&fake.status) = 204;
	let again = open(&fake, &dir); // the next launch
	assert_eq!(kinds(&again), ["session_start", "design", "session_start"]);
	again.flush(REQUEST_WAIT);
	let posts = fake.posts();
	assert_eq!(posts.len(), 1 + 2, "one refused try, then one batch per session");
	assert_ne!(posts[1]["session"], posts[2]["session"]);

	*lock(&fake.status) = 400;
	again.push(Event::new("design").name("refused"));
	again.flush(REQUEST_WAIT);
	assert!(lock(&again.state).queue.is_empty(), "a 4xx is final");
	assert!(lock(&again.state).warned);

	let unreachable = Core::open(Options {
		key: "pk_test".into(),
		version: "1".into(),
		endpoint: "http://127.0.0.1:9".into(),
		data_dir: Some(temp_dir()),
		..Options::default()
	})
	.unwrap();
	unreachable.flush(REQUEST_WAIT);
	assert_eq!(kinds(&unreachable), ["session_start"], "offline: kept");
}

#[test]
fn the_timer_waits_longer_after_each_failed_send_as_the_ts_sdk_does() {
	let cases = contract()["retryTicks"].as_array().expect("cases").clone();
	assert!(cases.len() >= 10);
	for c in cases {
		let n = |key: &str| c[key].as_u64().unwrap();
		let got = retry_ticks(n("failures") as u32, Duration::from_millis(n("intervalMs")));
		assert_eq!(u64::from(got), n("expect"), "{c}");
	}
	let fake = Fake::new();
	*lock(&fake.status) = 503;
	let core = open(&fake, &temp_dir());
	core.flush(REQUEST_WAIT);
	// The timer's ticks at which it sends, of the next `n`.
	let tried = |n: u32| -> Vec<u32> {
		(1..=n)
			.filter(|_| {
				let due = core.tick();
				if due {
					core.flush(REQUEST_WAIT);
				}
				due
			})
			.collect()
	};
	assert_eq!(tried(90), [2, 6, 14, 30, 60, 90], "at most 5 minutes apart");
	assert_eq!(fake.posts().len(), 7);
	*lock(&fake.status) = 204;
	core.flush(REQUEST_WAIT); // asked to send now, it does
	assert!(lock(&core.state).queue.is_empty());
	assert_eq!(tried(3), [1, 2, 3], "a send that works ends the waiting");
}

#[test]
fn coming_back_after_a_long_break_downloads_the_config_again() {
	let fake = Fake::new();
	let core = Arc::new(open(&fake, &temp_dir()));
	let sending = Arc::clone(&core);
	let thread = thread::spawn(move || sending.run());
	eventually("the first send", || fake.posts().len() == 1);
	*lock(&fake.config) = r#"{"v":1,"values":{"speed":2},"experiments":[]}"#.into();
	core.record_pause();
	core.resume();
	core.pause();
	eventually("the pause is sent", || fake.sent().len() == 3);
	assert_eq!(fake.queries(CONFIG_PATH).len(), 1, "not after a short break");
	lock(&core.state).paused_at = Some(now_ms() - NEW_SESSION_AFTER_MS - 1);
	core.resume();
	eventually("the new config applies", || {
		lock(&core.state).values.get("speed").is_some()
	});
	eventually("the new session is sent", || fake.sent().len() == 4);
	assert_eq!(fake.queries(CONFIG_PATH).len(), 2);
	lock(&core.state).stopped = true;
	core.wake.notify_all();
	thread.join().unwrap();
}

#[test]
fn the_queue_keeps_the_newest_500_and_sends_100_at_a_time() {
	let fake = Fake::new();
	let core = open(&fake, &temp_dir());
	for i in 0..(MAX_QUEUE + 10) {
		core.push(Event::new("design").name(&format!("e{i}")));
	}
	let st = lock(&core.state);
	assert_eq!(st.queue.len(), MAX_QUEUE);
	assert_eq!(st.queue[0].e.name.as_deref(), Some("e10"), "the oldest went first");
	drop(st);
	core.flush(REQUEST_WAIT);
	let sizes: Vec<usize> = fake
		.posts()
		.iter()
		.map(|b| b["events"].as_array().unwrap().len())
		.collect();
	assert_eq!(sizes, [100; 5]);
}

#[test]
fn a_heavy_queue_goes_in_batches_within_the_byte_budget() {
	let fake = Fake::new();
	let core = open(&fake, &temp_dir());
	for i in 0..100 {
		core.push(
			Event::new("error")
				.name(&format!("boom {i}"))
				.detail(Some(&"d".repeat(4000))),
		);
	}
	core.flush(REQUEST_WAIT);
	let posts = fake.posts();
	assert!(posts.len() > 2, "{} batches", posts.len());
	for body in &posts {
		assert!(serde_json::to_string(body).unwrap().len() <= MAX_BATCH_BYTES);
	}
	let sent: usize = posts.iter().map(|b| b["events"].as_array().unwrap().len()).sum();
	assert_eq!(sent, 101);
	assert!(lock(&core.state).queue.is_empty());
}

#[test]
fn the_saved_queue_keeps_the_newest_events_within_the_byte_budget() {
	let fake = Fake::new();
	let dir = temp_dir();
	let core = open(&fake, &dir);
	for i in 0..300 {
		core.push(
			Event::new("error")
				.name(&format!("boom {i}"))
				.detail(Some(&"d".repeat(4000))),
		);
	}
	core.save();
	let text = fs::read_to_string(dir.join(QUEUE_FILE)).unwrap();
	assert!(text.len() <= MAX_QUEUE_BYTES, "{} bytes", text.len());
	let st = lock(&core.state);
	assert!(st.queue.len() < 300 && st.queue.len() > 200, "{} kept", st.queue.len());
	assert_eq!(
		st.queue.last().unwrap().e.name.as_deref(),
		Some("boom 299"),
		"the newest stay"
	);
}

#[test]
fn opting_out_stops_everything_and_is_remembered() {
	let fake = Fake::new();
	let dir = temp_dir();
	let core = open(&fake, &dir);
	core.opt_out(true);
	core.push(Event::new("design").name("ignored"));
	core.flush(REQUEST_WAIT);
	assert!(fake.posts().is_empty());
	assert!(!dir.join(QUEUE_FILE).exists());
	drop(core);
	let again = open(&fake, &dir);
	assert!(lock(&again.state).opted_out);
	assert!(kinds(&again).is_empty(), "no session for a player who opted out");
	again.opt_out(false);
	assert_eq!(kinds(&again), ["session_start"]);
	assert!(!dir.join(OPT_OUT_FILE).exists());
}

/// Waits up to 5 seconds for the sending thread.
fn eventually(what: &str, done: impl Fn() -> bool) {
	let start = Instant::now();
	while !done() {
		assert!(start.elapsed() < Duration::from_secs(5), "{what}");
		thread::sleep(Duration::from_millis(5));
	}
}

#[test]
fn a_player_who_opted_out_causes_no_request_at_start_and_opting_back_in_downloads_the_config() {
	let fake = Fake::new();
	let dir = temp_dir();
	open(&fake, &dir).opt_out(true);
	write_file(
		&dir.join(CONFIG_FILE),
		r#"{"v":1,"values":{"speed":2},"experiments":[]}"#,
	);
	let core = Arc::new(open(&fake, &dir));
	let sending = Arc::clone(&core);
	let thread = thread::spawn(move || sending.run());
	assert!(core.wait_ready(Duration::from_secs(5)), "ready without a download");
	core.push(Event::new("design").name("ignored"));
	core.pause();
	core.resume();
	core.flush(REQUEST_WAIT);
	assert!(lock(&fake.hits).is_empty(), "no request at all");
	assert_eq!(lock(&core.state).values["speed"], 2, "the cached config applies");

	core.opt_out(false);
	eventually("the config is downloaded", || lock(&core.state).values.is_empty());
	eventually("the new session is sent", || !fake.posts().is_empty());
	assert_eq!(fake.sent(), [("session_start".into(), None)]);
	core.opt_out(true);
	core.opt_out(false);
	eventually("sending goes on", || fake.posts().len() == 2);
	assert_eq!(fake.queries(CONFIG_PATH).len(), 1, "downloaded once a launch");
	lock(&core.state).stopped = true;
	core.wake.notify_all();
	thread.join().unwrap();
}

#[test]
fn opting_out_holds_when_it_cannot_be_written_down() {
	let fake = Fake::new();
	let dir = temp_dir();
	let core = open(&fake, &dir);
	core.save();
	fs::create_dir(dir.join(OPT_OUT_FILE)).unwrap(); // a folder in its place: the write fails
	core.opt_out(true);
	core.push(Event::new("design").name("ignored"));
	core.load_config();
	core.flush(REQUEST_WAIT);
	core.shutdown();
	assert!(lock(&core.state).opted_out);
	assert!(lock(&fake.hits).is_empty(), "no request at all");
}

#[test]
fn a_damaged_event_in_the_saved_queue_does_not_stop_the_game() {
	let fake = Fake::new();
	for damaged in ["[null]", r#"[1,"x",[],{}]"#, "{broken"] {
		let dir = temp_dir();
		fs::create_dir_all(&dir).unwrap();
		fs::write(dir.join(QUEUE_FILE), damaged).unwrap();
		assert_eq!(kinds(&open(&fake, &dir)), ["session_start"], "{damaged}");
	}
}

#[test]
fn a_build_with_a_new_key_takes_over_what_the_game_saved_under_its_old_ones() {
	let fake = Fake::new();
	let base = temp_dir();
	let options = |key: &str, previous: &[&str]| Options {
		previous_keys: previous.iter().map(|k| (*k).to_string()).collect(),
		..Options::new(key, "1")
	};
	let folder = |o: &Options| own_dir(o, Some(base.clone())).unwrap();

	let old = folder(&options("pk_old", &[]));
	assert_eq!(old, base.join("maywind").join("pk_old"));
	let before = open(&fake, &old);
	before.opt_out(true);
	let install = before.install.clone();
	drop(before);

	// "" and a key without a usable character name no folder of their own: they must not move the others'.
	let new = folder(&options("pk_new", &["", "/", "pk_never_played", "pk_old"]));
	assert_eq!(new, base.join("maywind").join("pk_new"));
	let after = open(&fake, &new);
	assert_eq!(after.install, install, "the same install");
	assert!(lock(&after.state).opted_out, "still opted out");
	assert!(!old.exists(), "moved, not copied");

	// What the new key already has wins, and a folder the game chose itself is left alone.
	fs::create_dir_all(&old).unwrap();
	assert_eq!(folder(&options("pk_new", &["pk_old"])), new);
	assert!(old.exists());
	let chosen = Options {
		data_dir: Some(base.join("chosen")),
		..options("pk_newer", &["pk_old"])
	};
	assert_eq!(folder(&chosen), base.join("chosen"));
	assert!(old.exists());
	assert!(matches!(
		own_dir(&options("pk_new", &[]), None),
		Err(InitError::NoDataDir)
	));
}

#[test]
fn a_folder_that_cannot_be_renamed_is_used_where_it_is() {
	let base = temp_dir();
	let old = base.join("maywind").join("pk_old");
	fs::create_dir_all(&old).unwrap();
	let o = Options {
		// Too long for a folder name, so the rename fails.
		previous_keys: vec!["pk_old".into()],
		..Options::new("k".repeat(300), "1")
	};
	assert_eq!(own_dir(&o, Some(base)).unwrap(), old);
}

#[test]
fn remote_config_values_variants_and_listeners() {
	let fake = Fake::new();
	let dir = temp_dir();
	*lock(&fake.config) = r#"{"v":3,"values":{"speed":2.5,"title":"Hi"},"experiments":[{"id":"level6","variants":[
		{"name":"control","weight":0,"values":{}},{"name":"easier","weight":1,"values":{"speed":1.5}}]}]}"#
		.into();
	let core = open(&fake, &dir);
	let calls = Arc::new(AtomicU32::new(0));
	let seen = Arc::clone(&calls);
	lock(&core.listeners).push((1, Arc::new(move || _ = seen.fetch_add(1, Ordering::SeqCst))));
	assert!(!core.wait_ready(Duration::from_millis(1)));
	core.load_config();
	assert!(core.wait_ready(Duration::from_millis(1)));
	assert_eq!(calls.load(Ordering::SeqCst), 1);
	let st = lock(&core.state);
	assert_eq!(st.values["speed"], 1.5, "the variant's values win");
	assert_eq!(st.values["title"], "Hi");
	assert_eq!(st.assigned.get("level6").map(String::as_str), Some("easier"));
	drop(st);

	// The variant is reported once, and again only when it changes.
	core.flush(REQUEST_WAIT);
	core.push(Event::new("design").name("later"));
	core.flush(REQUEST_WAIT);
	let posts = fake.posts();
	assert_eq!(posts[0]["ab"]["level6"], "easier");
	assert!(posts[1].get("ab").is_none());

	// Offline at the next launch: the cached copy.
	*lock(&fake.config) = "not json".into();
	let again = open(&fake, &dir);
	again.load_config();
	assert_eq!(lock(&again.state).values["speed"], 1.5);
}

#[test]
fn pausing_ends_the_session_with_its_frame_rate_and_a_long_break_starts_a_new_one() {
	let fake = Fake::new();
	let core = open(&fake, &temp_dir());
	let start = Instant::now();
	for i in 0..=90u64 {
		// 60 frames of 16 ms and 30 of 100 ms
		let at = if i <= 60 { i * 16 } else { 960 + (i - 60) * 100 };
		lock(&core.state).frames.tick(start + Duration::from_millis(at));
	}
	core.record_pause();
	core.record_pause(); // twice is once
	let st = lock(&core.state);
	let e: Vec<(&str, Option<&str>, Option<f64>)> = st
		.queue
		.iter()
		.map(|q| (q.e.kind.as_str(), q.e.name.as_deref(), q.e.value))
		.collect();
	assert_eq!(e[1], ("perf", Some("fps"), Some(22.727)), "90 frames in 3960 ms");
	assert_eq!(e[2], ("perf", Some("slow_frames"), Some(33.333)));
	assert_eq!(e[3].0, "session_end");
	assert_eq!(e.len(), 4);
	let session = st.session.clone();
	drop(st);

	core.resume();
	assert_eq!(
		lock(&core.state).session,
		session,
		"back within 5 minutes: the same session"
	);
	core.record_pause();
	lock(&core.state).paused_at = Some(now_ms() - NEW_SESSION_AFTER_MS - 1);
	core.resume();
	let st = lock(&core.state);
	assert_ne!(st.session, session);
	assert_eq!(st.queue.last().map(|q| q.e.kind.as_str()), Some("session_start"));
}

#[test]
fn init_needs_an_endpoint() {
	let none = Options::new("pk_test", "1");
	assert!(matches!(Core::open(none), Err(InitError::MissingEndpoint)));
	assert!(InitError::MissingEndpoint.to_string().contains("endpoint"));
}

#[test]
fn init_needs_a_key_a_version_and_a_folder() {
	let bad = Options {
		key: String::new(),
		version: "1".into(),
		..Options::default()
	};
	assert!(matches!(Core::open(bad), Err(InitError::MissingKeyOrVersion)));
	assert_eq!(encode("pk_a b/ż"), "pk_a%20b%2F%C5%BC");
	assert!(default_dir().is_some() || cfg!(target_os = "android"));
}

#[test]
fn shutdown_ends_the_session_and_sends_what_is_queued() {
	let fake = Fake::new();
	let core = open(&fake, &temp_dir());
	core.push(Event::new("design").name("last"));
	core.shutdown();
	let sent: Vec<String> = fake.sent().into_iter().map(|(t, _)| t).collect();
	assert_eq!(sent, ["session_start", "design", "session_end"]);
	assert!(lock(&core.state).stopped);
}

#[test]
fn fields_preserve_types_and_text_and_refuse_non_finite_numbers() {
	let fields = Fields::from([
		("hero".into(), FieldValue::Str("ma\0ge".repeat(100))),
		("lvl".into(), FieldValue::Num(3.0)),
		("boss".into(), FieldValue::Bool(false)),
	]);
	let e = Event::new("design").name("pick").fields(Some(&fields));
	assert_eq!(problem(&e), None);
	let json = serde_json::to_value(&e).unwrap();
	assert_eq!(
		json["fields"]["hero"],
		"ma ge"
			.repeat(100)
			.chars()
			.take(contract()["maxFieldText"].as_u64().unwrap() as usize)
			.collect::<String>()
	);
	assert_eq!(json["fields"]["lvl"], 3.0);
	assert_eq!(json["fields"]["boss"], false);
	assert!(
		serde_json::to_value(Event::new("design"))
			.unwrap()
			.get("fields")
			.is_none()
	);
	for n in [f64::NAN, f64::INFINITY, f64::NEG_INFINITY] {
		let fields = Fields::from([("n".into(), FieldValue::Num(n))]);
		assert_eq!(
			problem(&Event::new("design").name("x").fields(Some(&fields))),
			Some("bad field value")
		);
	}
}

#[test]
fn field_controls_are_collapsed_before_cutting() {
	for text in [
		"\u{1}".repeat(150) + "abc",
		"\0\u{1f}\u{7f}\u{9f}\u{2028}\u{2029}abc".into(),
	] {
		let fields = Fields::from([("text".into(), FieldValue::Str(text))]);
		let e = Event::new("design").name("pick").fields(Some(&fields));
		assert_eq!(serde_json::to_value(e).unwrap()["fields"]["text"], " abc");
	}
}

#[test]
fn detail_cleaning_matches_the_contract_and_counts_unicode_scalars() {
	for case in contract()["cleanDetail"].as_array().expect("cleaning cases") {
		assert_eq!(clean_detail(case["input"].as_str().unwrap()), case["expect"]);
	}
	assert_eq!(clean_detail(&"😀".repeat(MAX_DETAIL + 1)), "😀".repeat(MAX_DETAIL));
	let controls: String = (0..=0x9f)
		.filter_map(char::from_u32)
		.filter(|c| is_control(*c))
		.collect();
	assert_eq!(clean_detail(&controls), " ".repeat(9) + "\t\n  \n" + &" ".repeat(51));
	for detail in [None, Some("")] {
		let e = Event::new("error").name("boom").detail(detail);
		assert!(serde_json::to_value(e).unwrap().get("detail").is_none());
	}
}

#[test]
fn panic_reporting_skips_a_held_lock_and_failed_storage_without_panicking() {
	let dir = temp_dir();
	let core = Core::open(Options {
		key: "pk_panic".into(),
		version: "1".into(),
		endpoint: "http://127.0.0.1:9".into(),
		data_dir: Some(dir.clone()),
		..Options::default()
	})
	.unwrap();
	let held = lock(&core.state);
	core.report_panic("held lock");
	drop(held);
	assert_eq!(kinds(&core), ["session_start"]);
	fs::remove_dir_all(&dir).unwrap();
	core.report_panic("storage unavailable");
	assert_eq!(kinds(&core), ["session_start", "error"]);
	let st = lock(&core.state);
	assert!(
		st.queue
			.last()
			.unwrap()
			.e
			.detail
			.as_ref()
			.is_some_and(|s| !s.is_empty())
	);
}

#[test]
fn error_messages_share_details_privacy_rules() {
	for case in contract()["cleanMessage"].as_array().expect("message cleaning cases") {
		assert_eq!(clean_message(case["input"].as_str().unwrap()), case["expect"]);
	}
	for case in contract()["cleanDetail"].as_array().unwrap().iter().skip(3) {
		// Long detail cases have a different bound; message-bound privacy is tested separately. A message turns line
		// breaks and tabs into spaces before redaction, where a name may hold spaces: those cases differ by design.
		let input = case["input"].as_str().unwrap();
		if input.chars().count() > 2 * MAX_MESSAGE || input.chars().any(is_control) {
			continue;
		}
		let expected = case["expect"].as_str().unwrap().replace('\n', " ");
		assert_eq!(clean_message(case["input"].as_str().unwrap()), expected);
	}
}

#[test]
fn panic_detail_drops_machinery_before_the_character_limit() {
	let prefix = format!(
		"   0: maywind::Core::report_panic\n             at /home/sdk/lib.rs:1:2\n   1: maywind::capture_panics::{{{{closure}}}}\n   2: std::panicking::rust_panic_with_hook\n   3: __rust_start_panic\n   4: rust_begin_unwind\n   5: core::panicking::panic_fmt\n             at {}:1:2\n",
		"x".repeat(MAX_DETAIL)
	);
	let game = "   6: game::boss\n             at /home/alice/game.rs:12:3\n   7: game::run\n   8: std::panicking::catch_unwind\n";
	assert_eq!(panic_detail(&(prefix + game)), game);
	assert_eq!(panic_detail(game), game);
}

#[test]
fn qualified_panic_frames_are_runtime() {
	let game = "5: game::boss\n at game.rs:1:2\n";
	let prefix = "0: <maywind::Core>::report_panic\n1: <std::backtrace::Backtrace>::create\n2: <core::option::Option<u32>>::unwrap\n3: <usize as core::slice::index::SliceIndex<[u32]>>::index\n4: <alloc::vec::Vec<u32> as core::ops::index::Index<usize>>::index\n";
	assert_eq!(panic_detail(&(prefix.to_owned() + game)), game);
}
#[test]
fn redaction_is_bounded_and_sequential() {
	assert_eq!(
		clean_message(&(" ".repeat(MAX_MESSAGE * 2) + "late")),
		"Message too long to keep"
	);
	assert_eq!(
		clean_detail(&("\r".repeat(MAX_DETAIL * 2) + "late")),
		"\n".repeat(MAX_DETAIL)
	);
	assert_eq!(clean_detail("file:///C:/Users/alice/Users/bob/x.ts"), "file://~~/x.ts");
	for (input, expected) in [
		("https://x/a?q=secret\u{85}after", "https://x/a after"),
		("https://x/a?q=secret\u{feff}after", "https://x/a\u{feff}after"),
	] {
		assert_eq!(clean_detail(input), expected);
		assert_eq!(clean_message(input), expected);
	}
}

#[test]
fn unknown_panic_frames_do_not_stop_trimming() {
	let game = "3: game::boss\n at game.rs:1:2\n";
	assert_eq!(
		panic_detail(&("0: maywind::Core::report_panic\n1: <unknown>\n2: unknown\n".to_owned() + game)),
		game
	);
	assert_eq!(panic_detail("0: <unknown>\n1: unknown\n"), "");
}

#[test]
fn bounded_error_text_drops_partial_private_tokens() {
	for limit in [MAX_MESSAGE, MAX_DETAIL] {
		let mut prefix = "/Users/bob/ ".repeat((2 * limit - 12) / 12);
		prefix.push_str(&" ".repeat(2 * limit - 12 - prefix.len()));
		let input = prefix.clone() + "/Users/alice/game.ts more";
		let clean = if limit == MAX_MESSAGE {
			clean_message
		} else {
			clean_detail
		};
		assert_eq!(clean(&input), clean(&prefix));
		assert!(!clean(&input).contains("alice"));
		assert_eq!(clean(&"x".repeat(2 * limit + 1)).is_empty(), limit == MAX_DETAIL);
		assert_eq!(clean(&"x".repeat(2 * limit)), "x".repeat(limit));
	}
}

// --- time to playable and memory

fn perf(core: &Core, name: &str) -> Vec<f64> {
	lock(&core.state)
		.queue
		.iter()
		.filter(|q| q.e.kind == "perf" && q.e.name.as_deref() == Some(name))
		.filter_map(|q| q.e.value)
		.collect()
}

#[test]
fn the_perf_names_are_the_contracts() {
	assert_eq!(PERF_BOOT, "boot");
	assert_eq!(PERF_MEMORY, "memory_mb");
	let c = contract();
	assert_eq!(c["perf"]["boot"], PERF_BOOT);
	assert_eq!(c["perf"]["memory"], PERF_MEMORY);
}

#[test]
fn playable_sends_boot_once_per_session() {
	let fake = Fake::new();
	let core = open(&fake, &temp_dir());
	let start = lock(&core.state).boot_start.unwrap();
	core.playable(start + Duration::from_micros(2_345_678));
	core.playable(start + Duration::from_secs(9)); // the second call in a session does nothing
	assert_eq!(perf(&core, "boot"), [2345.678]);
	assert!(lock(&core.state).queue.iter().all(|q| problem(&q.e).is_none()));
}

#[test]
fn a_new_session_measures_boot_from_its_own_start() {
	let fake = Fake::new();
	let core = open(&fake, &temp_dir());
	lock(&core.state).boot_start = Instant::now().checked_sub(Duration::from_secs(5));
	core.playable(Instant::now());
	let first = perf(&core, "boot")[0];
	assert!(first >= 5000.0, "the first session started five seconds ago: {first}");

	core.record_pause();
	lock(&core.state).paused_at = Some(now_ms() - NEW_SESSION_AFTER_MS - 1);
	core.resume(); // a new session starts here, with a new start
	core.playable(Instant::now());
	let second = perf(&core, "boot")[1];
	assert!(
		second < first,
		"measured from the resume, not the first start: {second} vs {first}"
	);
	assert!(second < 5000.0);
}

#[test]
fn memory_sends_memory_mb_rounded_to_one_decimal() {
	let fake = Fake::new();
	let core = open(&fake, &temp_dir());
	core.push(memory_event(412.349));
	core.push(memory_event(f64::NAN)); // refused by problem(), not queued
	assert_eq!(perf(&core, "memory_mb"), [412.3]);
}

#[test]
fn memory_is_sampled_every_60_seconds_while_in_front() {
	let fake = Fake::new();
	let core = open(&fake, &temp_dir());
	let start = lock(&core.state).boot_start.unwrap();
	core.sample_memory(start + Duration::from_secs(59), || Some(100.0));
	assert!(perf(&core, "memory_mb").is_empty(), "not yet");
	core.sample_memory(start + Duration::from_secs(60), || Some(100.04));
	core.sample_memory(start + Duration::from_secs(119), || Some(200.0));
	assert_eq!(perf(&core, "memory_mb"), [100.0]);
	core.sample_memory(start + Duration::from_secs(120), || None); // unreadable: nothing is sent
	core.record_pause();
	core.sample_memory(start + Duration::from_secs(300), || Some(300.0));
	assert_eq!(perf(&core, "memory_mb"), [100.0], "paused: no sample");
	core.resume();
	core.sample_memory(start + Duration::from_secs(300), || Some(300.0));
	assert_eq!(perf(&core, "memory_mb"), [100.0, 300.0]);
}

#[test]
fn resident_memory_is_read_on_linux_and_android_only() {
	let mb = resident_mb();
	if cfg!(any(target_os = "linux", target_os = "android")) {
		assert!(mb.is_some_and(|m| m > 0.0));
	} else {
		assert_eq!(mb, None);
	}
}

#[test]
fn automatic_memory_sampling_can_be_turned_off() {
	let fake = Fake::new();
	let mut o = Options::new("pk_test", "1");
	o.endpoint = "http://127.0.0.1:9".into();
	o.data_dir = Some(temp_dir());
	o.memory = false;
	let off = Core::open(o).unwrap();
	let start = lock(&off.state).boot_start.unwrap();
	off.tick_memory(start + Duration::from_secs(600), || Some(100.0));
	assert!(perf(&off, "memory_mb").is_empty(), "off: nothing is queued");

	let on = open(&fake, &temp_dir());
	let start = lock(&on.state).boot_start.unwrap();
	on.tick_memory(start + Duration::from_secs(600), || Some(100.0));
	assert_eq!(perf(&on, "memory_mb"), [100.0], "on by default");
}
