//! Maywind's C ABI: the Rust SDK behind `extern "C"` functions, declared in `include/maywind.h`, for C, C++ (through
//! `include/maywind.hpp`) and anything else with a C FFI. Built as a static library.
//!
//! Strings go in as NUL-terminated UTF-8 (NULL for "none" where a parameter is optional); strings come out through a
//! buffer the caller passes. An optional number is a pointer to it, or NULL.

use std::collections::HashMap;
use std::ffi::{CStr, c_char, c_int, c_void};
use std::path::PathBuf;
use std::sync::{Mutex, MutexGuard, OnceLock};
use std::time::Duration;

use maywind::{AdAction, ConfigListener, InitError, Options, Progress, Severity};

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

/// 0: started (or already running). 1: key or version missing. 2: no data_dir on an OS that needs one (Android).
/// 3: the data folder could not be made.
#[unsafe(no_mangle)]
pub extern "C" fn maywind_init(
	key: *const c_char,
	version: *const c_char,
	endpoint: *const c_char,
	data_dir: *const c_char,
) -> c_int {
	let mut o = Options {
		key: text(key),
		version: text(version),
		..Options::default()
	};
	if let Some(e) = opt_text(endpoint).filter(|e| !e.is_empty()) {
		o.endpoint = e;
	}
	o.data_dir = opt_text(data_dir).filter(|d| !d.is_empty()).map(PathBuf::from);
	match maywind::init(o) {
		Ok(()) => 0,
		Err(InitError::MissingKeyOrVersion) => 1,
		Err(InitError::NoDataDir) => 2,
		Err(InitError::DataDir(_)) => 3,
	}
}

#[unsafe(no_mangle)]
pub extern "C" fn maywind_wait_ready(timeout_ms: u64) -> bool {
	maywind::wait_ready(Duration::from_millis(timeout_ms))
}

/// `status`: 0 start, 1 complete, 2 fail.
#[unsafe(no_mangle)]
pub extern "C" fn maywind_progress(stage: *const c_char, status: c_int, value: *const f64) {
	let status = match status {
		0 => Progress::Start,
		1 => Progress::Complete,
		_ => Progress::Fail,
	};
	maywind::progress(&text(stage), status, opt_number(value));
}

#[unsafe(no_mangle)]
pub extern "C" fn maywind_design(name: *const c_char, value: *const f64) {
	maywind::design(&text(name), opt_number(value));
}

#[unsafe(no_mangle)]
pub extern "C" fn maywind_purchase(item: *const c_char, amount: f64, currency: *const c_char, place: *const c_char) {
	maywind::purchase(&text(item), amount, &text(currency), opt_text(place).as_deref());
}

#[unsafe(no_mangle)]
pub extern "C" fn maywind_earn(currency: *const c_char, amount: f64, from: *const c_char) {
	maywind::earn(&text(currency), amount, opt_text(from).as_deref());
}

#[unsafe(no_mangle)]
pub extern "C" fn maywind_spend(currency: *const c_char, amount: f64, on: *const c_char) {
	maywind::spend(&text(currency), amount, opt_text(on).as_deref());
}

/// `action`: 0 show, 1 click, 2 reward, 3 fail.
#[unsafe(no_mangle)]
pub extern "C" fn maywind_ad(placement: *const c_char, action: c_int, network: *const c_char, revenue: *const f64) {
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
	);
}

/// `severity`: 0 info, 1 warning, 2 error, 3 critical.
#[unsafe(no_mangle)]
pub extern "C" fn maywind_error(message: *const c_char, severity: c_int) {
	let severity = match severity {
		0 => Severity::Info,
		1 => Severity::Warning,
		2 => Severity::Error,
		_ => Severity::Critical,
	};
	maywind::error(&text(message), severity);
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
pub extern "C" fn maywind_pause() {
	maywind::pause();
}

#[unsafe(no_mangle)]
pub extern "C" fn maywind_resume() {
	maywind::resume();
}

#[unsafe(no_mangle)]
pub extern "C" fn maywind_frame() {
	maywind::frame();
}

#[unsafe(no_mangle)]
pub extern "C" fn maywind_shutdown() {
	maywind::shutdown();
}
