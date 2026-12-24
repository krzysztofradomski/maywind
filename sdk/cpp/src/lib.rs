//! Maywind's C ABI: the Rust SDK behind `extern "C"` functions, declared in `include/maywind.h`, for C, C++ (through
//! `include/maywind.hpp`) and anything else with a C FFI. Built as a static library.
//!
//! Strings go in as NUL-terminated UTF-8 (NULL for "none" where a parameter is optional); strings come out through a
//! buffer the caller passes. An optional number is a pointer to it, or NULL.

use std::collections::HashMap;
use std::ffi::{CStr, c_char, c_int, c_void};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, MutexGuard, OnceLock};
use std::time::Duration;

use maywind::{AdAction, ConfigListener, InitError, Options, Progress, Severity};

/// What each batch's `sdk` says (see SDK_ID in sdk/wire.ts).
const SDK_ID: &str = concat!("cpp/", env!("CARGO_PKG_VERSION"));

/// Whether the SDK samples memory by itself, set by maywind_set_auto_memory before maywind_init.
static AUTO_MEMORY: AtomicBool = AtomicBool::new(true);

/// The game's earlier keys, newest first, named by maywind_add_previous_key before maywind_init.
static PREVIOUS_KEYS: Mutex<Vec<String>> = Mutex::new(Vec::new());

/// Opaque C handle. The header defines its ownership and synchronization rules.
#[allow(non_camel_case_types)]
pub struct maywind_fields(maywind::Fields);

fn opt_fields<'a>(fields: *const maywind_fields) -> Option<&'a maywind::Fields> {
	// SAFETY: the caller keeps the handle alive and does not mutate it during an event call.
	unsafe { fields.as_ref() }.map(|f| &f.0)
}

fn set_field(fields: *mut maywind_fields, name: *const c_char, value: maywind::FieldValue) {
	// SAFETY: the caller owns this handle and serializes changes, as maywind.h says.
	if let Some(f) = unsafe { fields.as_mut() } {
		f.0.insert(text(name), value);
	}
}

#[unsafe(no_mangle)]
pub extern "C" fn maywind_fields_new() -> *mut maywind_fields {
	Box::into_raw(Box::new(maywind_fields(maywind::Fields::new())))
}

#[unsafe(no_mangle)]
pub extern "C" fn maywind_fields_str(fields: *mut maywind_fields, name: *const c_char, value: *const c_char) {
	set_field(fields, name, maywind::FieldValue::Str(text(value)));
}

#[unsafe(no_mangle)]
pub extern "C" fn maywind_fields_num(fields: *mut maywind_fields, name: *const c_char, value: f64) {
	set_field(fields, name, maywind::FieldValue::Num(value));
}

#[unsafe(no_mangle)]
pub extern "C" fn maywind_fields_bool(fields: *mut maywind_fields, name: *const c_char, value: bool) {
	set_field(fields, name, maywind::FieldValue::Bool(value));
}

/// Releases an owned handle; NULL is allowed.
///
/// # Safety
/// A non-NULL handle must come from maywind_fields_new, be freed only once, and have no concurrent users.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn maywind_fields_free(fields: *mut maywind_fields) {
	if !fields.is_null() {
		// SAFETY: the caller frees a handle from maywind_fields_new exactly once, after all uses end.
		drop(unsafe { Box::from_raw(fields) });
	}
}

/// A string from C: "" for NULL, invalid UTF-8 replaced.
fn text(s: *const c_char) -> String {
	opt_text(s).unwrap_or_default()
}

fn opt_text(s: *const c_char) -> Option<String> {
	// SAFETY: the caller passes NULL or a NUL-terminated string that outlives the call, as maywind.h says.
	(!s.is_null()).then(|| unsafe { CStr::from_ptr(s) }.to_string_lossy().into_owned())
}

fn opt_number(v: *const f64) -> Option<f64> {
	// SAFETY: the caller passes NULL or a pointer to a double that outlives the call, as maywind.h says.
	(!v.is_null()).then(|| unsafe { *v })
}

/// Writes `s` and a NUL into `out` when it fits in `cap` bytes. Returns the bytes `s` needs with its NUL.
fn give(s: &str, out: *mut c_char, cap: usize) -> usize {
	let need = s.len() + 1;
	if !out.is_null() && cap >= need {
		// SAFETY: the caller passes a buffer of at least `cap` bytes, as maywind.h says; `need` <= `cap`.
		unsafe {
			std::ptr::copy_nonoverlapping(s.as_ptr(), out.cast::<u8>(), s.len());
			*out.add(s.len()) = 0;
		}
	}
	need
}

/// What maywind_init starts with, including what maywind_set_auto_memory and maywind_add_previous_key said before it.
fn start_options(key: String, version: String, endpoint: Option<String>, data_dir: Option<String>) -> Options {
	let mut o = Options::new(key, version);
	o.endpoint = endpoint.unwrap_or_default();
	o.memory = AUTO_MEMORY.load(Ordering::Relaxed);
	o.previous_keys = PREVIOUS_KEYS.lock().unwrap_or_else(|e| e.into_inner()).clone();
	o.data_dir = data_dir.filter(|d| !d.is_empty()).map(PathBuf::from);
	o
}

/// 0: started (or already running). 1: key or version missing. 2: no data_dir on an OS that needs one (Android).
/// 3: the data folder could not be made. 4: endpoint missing.
#[unsafe(no_mangle)]
pub extern "C" fn maywind_init(
	key: *const c_char,
	version: *const c_char,
	endpoint: *const c_char,
	data_dir: *const c_char,
) -> c_int {
	// Batches say "cpp/<this crate's version>", not the Rust crate's. First call wins, so set it before starting.
	maywind::set_sdk_id(SDK_ID);
	match maywind::init(start_options(
		text(key),
		text(version),
		opt_text(endpoint),
		opt_text(data_dir),
	)) {
		Ok(()) => 0,
		Err(InitError::MissingKeyOrVersion) => 1,
		Err(InitError::NoDataDir) => 2,
		Err(InitError::DataDir(_)) => 3,
		Err(InitError::MissingEndpoint) => 4,
	}
}

#[unsafe(no_mangle)]
pub extern "C" fn maywind_wait_ready(timeout_ms: u64) -> bool {
	maywind::wait_ready(Duration::from_millis(timeout_ms))
}

/// `status`: 0 start, 1 complete, 2 fail.
#[unsafe(no_mangle)]
pub extern "C" fn maywind_progress(
	stage: *const c_char,
	status: c_int,
	value: *const f64,
	fields: *const maywind_fields,
) {
	let status = match status {
		0 => Progress::Start,
		1 => Progress::Complete,
		_ => Progress::Fail,
	};
	maywind::progress(&text(stage), status, opt_number(value), opt_fields(fields));
}

#[unsafe(no_mangle)]
pub extern "C" fn maywind_design(name: *const c_char, value: *const f64, fields: *const maywind_fields) {
	maywind::design(&text(name), opt_number(value), opt_fields(fields));
}

#[unsafe(no_mangle)]
pub extern "C" fn maywind_purchase(
	item: *const c_char,
	amount: f64,
	currency: *const c_char,
	place: *const c_char,
	fields: *const maywind_fields,
) {
	maywind::purchase(
		&text(item),
		amount,
		&text(currency),
		opt_text(place).as_deref(),
		opt_fields(fields),
	);
}

#[unsafe(no_mangle)]
pub extern "C" fn maywind_earn(
	currency: *const c_char,
	amount: f64,
	from: *const c_char,
	fields: *const maywind_fields,
) {
	maywind::earn(&text(currency), amount, opt_text(from).as_deref(), opt_fields(fields));
}

#[unsafe(no_mangle)]
pub extern "C" fn maywind_spend(
	currency: *const c_char,
	amount: f64,
	on: *const c_char,
	fields: *const maywind_fields,
) {
	maywind::spend(&text(currency), amount, opt_text(on).as_deref(), opt_fields(fields));
}

/// `action`: 0 show, 1 click, 2 reward, 3 fail.
#[unsafe(no_mangle)]
pub extern "C" fn maywind_ad(
	placement: *const c_char,
	action: c_int,
	network: *const c_char,
	revenue: *const f64,
	fields: *const maywind_fields,
) {
	let action = match action {
		0 => AdAction::Show,
		1 => AdAction::Click,
		2 => AdAction::Reward,
		_ => AdAction::Fail,
	};
	maywind::ad(
		&text(placement),
		action,
		opt_text(network).as_deref(),
		opt_number(revenue),
		opt_fields(fields),
	);
}

/// `severity`: 0 info, 1 warning, 2 error, 3 critical.
#[unsafe(no_mangle)]
pub extern "C" fn maywind_error(
	message: *const c_char,
	severity: c_int,
	fields: *const maywind_fields,
	detail: *const c_char,
) {
	let severity = match severity {
		0 => Severity::Info,
		1 => Severity::Warning,
		2 => Severity::Error,
		_ => Severity::Critical,
	};
	maywind::error(
		&text(message),
		severity,
		opt_fields(fields),
		opt_text(detail).as_deref(),
	);
}

/// Opt in to Rust panic reporting; this does not catch C++ exceptions or native crashes.
#[unsafe(no_mangle)]
pub extern "C" fn maywind_capture_panics() {
	maywind::capture_panics();
}

/// A remote config value of one type, written to `out`. False, and `out` untouched, when the key isn't set or holds
/// another type.
fn config_into<T: serde::de::DeserializeOwned>(key: *const c_char, out: *mut T) -> bool {
	let Some(v) = maywind::config::<Option<T>>(&text(key), None) else {
		return false;
	};
	if !out.is_null() {
		// SAFETY: the caller passes NULL or a pointer to a T, as maywind.h says.
		unsafe { *out = v };
	}
	true
}

#[unsafe(no_mangle)]
pub extern "C" fn maywind_config_double(key: *const c_char, out: *mut f64) -> bool {
	config_into(key, out)
}

#[unsafe(no_mangle)]
pub extern "C" fn maywind_config_int(key: *const c_char, out: *mut i64) -> bool {
	config_into(key, out)
}

#[unsafe(no_mangle)]
pub extern "C" fn maywind_config_bool(key: *const c_char, out: *mut bool) -> bool {
	config_into(key, out)
}

/// A remote config string: the bytes it needs with its NUL (written to `out` when it fits), or 0 when the key isn't
/// set or isn't a string.
#[unsafe(no_mangle)]
pub extern "C" fn maywind_config_string(key: *const c_char, out: *mut c_char, cap: usize) -> usize {
	maywind::config::<Option<String>>(&text(key), None).map_or(0, |s| give(&s, out, cap))
}

/// The variant this install is in: the bytes it needs with its NUL (written to `out` when it fits), or 0 when the
/// experiment isn't running.
#[unsafe(no_mangle)]
pub extern "C" fn maywind_variant(experiment: *const c_char, out: *mut c_char, cap: usize) -> usize {
	maywind::variant(&text(experiment)).map_or(0, |v| give(&v, out, cap))
}

/// The caller's function and its pointer, sent to the SDK's thread. The caller promises both may be used from there.
struct Callback(extern "C" fn(*mut c_void), *mut c_void);
// SAFETY: maywind.h says the function runs on the SDK's own thread; passing `user` there is the caller's promise.
unsafe impl Send for Callback {}
// SAFETY: as above; the SDK only calls it, never shares `user` otherwise.
unsafe impl Sync for Callback {}

impl Callback {
	// A method, so the closure below captures the whole Callback (Send) rather than its raw pointer field (not Send).
	fn call(&self) {
		(self.0)(self.1);
	}
}

fn listeners() -> MutexGuard<'static, HashMap<u64, ConfigListener>> {
	static LISTENERS: OnceLock<Mutex<HashMap<u64, ConfigListener>>> = OnceLock::new();
	LISTENERS
		.get_or_init(Default::default)
		.lock()
		.unwrap_or_else(|e| e.into_inner())
}

/// Runs `f(user)` whenever config values arrive or change, on the SDK's thread. Returns an id for
/// `maywind_config_listener_stop`.
#[unsafe(no_mangle)]
pub extern "C" fn maywind_on_config(f: extern "C" fn(*mut c_void), user: *mut c_void) -> u64 {
	let cb = Callback(f, user);
	let listener = maywind::on_config(move || cb.call());
	let mut all = listeners();
	let id = all.keys().max().map_or(1, |n| n + 1);
	all.insert(id, listener);
	id
}

#[unsafe(no_mangle)]
pub extern "C" fn maywind_config_listener_stop(id: u64) {
	if let Some(l) = listeners().remove(&id) {
		l.stop();
	}
}

#[unsafe(no_mangle)]
pub extern "C" fn maywind_flush() {
	maywind::flush();
}

#[unsafe(no_mangle)]
pub extern "C" fn maywind_opt_out(off: bool) {
	maywind::opt_out(off);
}

#[unsafe(no_mangle)]
pub extern "C" fn maywind_is_opted_out() -> bool {
	maywind::is_opted_out()
}

#[unsafe(no_mangle)]
pub extern "C" fn maywind_install_id(out: *mut c_char, cap: usize) -> usize {
	maywind::install_id().map_or(0, |id| give(&id, out, cap))
}

#[unsafe(no_mangle)]
pub extern "C" fn maywind_pause() {
	maywind::pause();
}

#[unsafe(no_mangle)]
pub extern "C" fn maywind_resume() {
	maywind::resume();
}

/// Turns the 60-second memory sampling on or off. Call it before maywind_init.
#[unsafe(no_mangle)]
pub extern "C" fn maywind_set_auto_memory(on: bool) {
	AUTO_MEMORY.store(on, Ordering::Relaxed);
}

/// Names an earlier key of this game, for a build with a new one. Call it before maywind_init, newest first.
#[unsafe(no_mangle)]
pub extern "C" fn maywind_add_previous_key(key: *const c_char) {
	if let Some(key) = opt_text(key) {
		PREVIOUS_KEYS.lock().unwrap_or_else(|e| e.into_inner()).push(key);
	}
}

#[unsafe(no_mangle)]
pub extern "C" fn maywind_playable() {
	maywind::playable();
}

#[unsafe(no_mangle)]
pub extern "C" fn maywind_memory(mb: f64) {
	maywind::memory(mb);
}

#[unsafe(no_mangle)]
pub extern "C" fn maywind_frame() {
	maywind::frame();
}

#[unsafe(no_mangle)]
pub extern "C" fn maywind_shutdown() {
	maywind::shutdown();
}

#[cfg(test)]
mod tests {
	use super::*;
	use std::io::{BufRead, BufReader, Read, Write};
	use std::net::TcpListener;
	use std::sync::mpsc;

	// SDK_ID of sdk/wire.ts, without a regex crate.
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
	fn the_sdk_id_agrees_with_the_contract() {
		let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../contract.json");
		let c: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap();
		let cases = c["sdkId"]["cases"].as_array().unwrap();
		assert!(!cases.is_empty());
		for case in cases {
			let input = case["input"].as_str().unwrap();
			assert_eq!(is_sdk_id(input), case["expect"].as_bool().unwrap(), "{input}");
		}
		assert!(is_sdk_id(SDK_ID), "{SDK_ID}");
		assert!(SDK_ID.starts_with("cpp/"));
	}

	// One fake server that keeps the body of the first event batch it gets.
	fn serve() -> (String, mpsc::Receiver<(String, String)>) {
		let listener = TcpListener::bind("127.0.0.1:0").unwrap();
		let endpoint = format!("http://{}", listener.local_addr().unwrap());
		let (tx, rx) = mpsc::channel();
		std::thread::spawn(move || {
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
				let (status, payload) = if path.split('?').next() == Some("/v1/e") {
					let _ = tx.send((path.clone(), String::from_utf8_lossy(&body).into_owned()));
					("204 No Content", "")
				} else {
					("200 OK", r#"{"v":0,"values":{},"experiments":[]}"#)
				};
				let _ = write!(
					reader.get_mut(),
					"HTTP/1.1 {status}\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{payload}",
					payload.len()
				);
			}
		});
		(endpoint, rx)
	}

	#[test]
	fn a_sent_batch_says_cpp_and_this_crates_version() {
		let (endpoint, batches) = serve();
		let dir = std::env::temp_dir().join(format!("maywind-c-{}", std::process::id()));
		let (key, version) = (c"pk_c".as_ptr(), c"1.0.0".as_ptr());
		let endpoint = std::ffi::CString::new(endpoint).unwrap();
		let dir = std::ffi::CString::new(dir.to_str().unwrap()).unwrap();
		assert_eq!(maywind_init(key, version, endpoint.as_ptr(), dir.as_ptr()), 0);
		maywind_playable();
		maywind_playable(); // once per session
		maywind_memory(12.34);
		maywind_flush();
		let (url, body) = batches.recv_timeout(Duration::from_secs(10)).expect("a batch");
		assert_eq!(url, "/v1/e?k=pk_c", "the key rides in the event URL");
		let sent: serde_json::Value = serde_json::from_str(&body).unwrap();
		assert_eq!(sent["sdk"], concat!("cpp/", env!("CARGO_PKG_VERSION")));
		assert!(is_sdk_id(sent["sdk"].as_str().unwrap()));
		// The sending thread may have sent the first batch before the calls above: collect until memory_mb arrives.
		let mut perf: Vec<(String, f64)> = Vec::new();
		let mut next = Some(sent);
		while let Some(batch) = next.take() {
			for e in batch["events"].as_array().unwrap() {
				if e["type"] == "perf" {
					perf.push((e["name"].as_str().unwrap().into(), e["value"].as_f64().unwrap()));
				}
			}
			if !perf.iter().any(|(name, _)| name == "memory_mb") {
				let (_, more) = batches.recv_timeout(Duration::from_secs(10)).expect("another batch");
				next = Some(serde_json::from_str(&more).unwrap());
			}
		}
		assert_eq!(perf.iter().filter(|(name, _)| name == "boot").count(), 1);
		assert!(perf.contains(&("memory_mb".into(), 12.3)));
	}

	#[test]
	fn automatic_memory_sampling_can_be_turned_off_before_init() {
		assert!(AUTO_MEMORY.load(Ordering::Relaxed), "on by default");
		maywind_set_auto_memory(false);
		assert!(
			!start_options("k".into(), "1".into(), None, None).memory,
			"init starts without it"
		);
		maywind_set_auto_memory(true);
		assert!(start_options("k".into(), "1".into(), None, None).memory);
	}

	#[test]
	fn previous_keys_are_named_one_at_a_time_before_init() {
		maywind_add_previous_key(std::ptr::null());
		maywind_add_previous_key(c"pk_newer".as_ptr());
		maywind_add_previous_key(c"pk_older".as_ptr());
		let o = start_options("k".into(), "1".into(), None, None);
		assert_eq!(o.previous_keys, ["pk_newer", "pk_older"]);
	}

	#[test]
	fn fields_copy_replace_and_free() {
		let f = maywind_fields_new();
		maywind_fields_str(f, c"hero".as_ptr(), c"mage".as_ptr());
		maywind_fields_num(f, c"lvl".as_ptr(), 3.0);
		maywind_fields_bool(f, c"boss".as_ptr(), true);
		maywind_fields_num(f, c"lvl".as_ptr(), 4.0);
		let fields = opt_fields(f).unwrap();
		assert_eq!(fields.len(), 3);
		assert_eq!(fields["hero"], maywind::FieldValue::Str("mage".into()));
		assert_eq!(fields["lvl"], maywind::FieldValue::Num(4.0));
		assert_eq!(fields["boss"], maywind::FieldValue::Bool(true));
		assert!(opt_fields(std::ptr::null()).is_none());
		// SAFETY: this test owns f, and all borrows ended above.
		unsafe {
			maywind_fields_free(f);
			maywind_fields_free(std::ptr::null_mut());
		}
	}
}
