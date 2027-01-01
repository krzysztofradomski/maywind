//! Maywind for Rust: game analytics, remote config and A/B tests, for a Maywind server you run yourself.
//!
//! A port of the TypeScript SDK (`sdk/maywind.ts`), which is the reference: the same calls, events, queue, sessions
//! and variant pick. This crate's tests check it against `sdk/contract.json`, which is written from the TS SDK.
//!
//! ```no_run
//! use maywind::{AdAction, Progress, Severity};
//!
//! let mut options = maywind::Options::new("pk_...", env!("CARGO_PKG_VERSION"));
//! options.endpoint = "https://your-maywind.example".into();
//! maywind::init(options)
//! .expect("a key, a version and a folder for the queue");
//!
//! maywind::progress("level-3", Progress::Complete, Some(980.0), None);
//! maywind::design("shop:open", None, None);
//! maywind::purchase("coin_pack", 1.99, "USD", None, None);
//! maywind::earn("coins", 50.0, Some("level_reward"), None);
//! maywind::spend("coins", 200.0, Some("powerup"), None);
//! maywind::ad("level_end", AdAction::Show, Some("admob"), Some(0.01), None);
//! maywind::error("Boss fight crashed", Severity::Error, None, None);
//!
//! let speed: f64 = maywind::config("level6_wind_speed", 1.0);
//! maywind::playable(); // the game can be played: sends the time since init, once per session
//! maywind::memory(412.5); // resident memory in MB; it is also sampled every 60 seconds on Linux and Android
//! maywind::frame(); // once per frame, for frame rate on the Performance dashboard
//! maywind::pause(); // the window lost focus or the app went to the background
//! maywind::resume();
//! maywind::shutdown(); // before the game exits
//! ```
//!
//! Every call returns at once: events are queued in memory and on disk, and a background thread sends them every
//! 10 seconds, on `pause`, and on `shutdown`. Calls before `init` do nothing. The platform is the OS this was
//! compiled for; the runtime is always `app`.

use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Condvar, Mutex, MutexGuard, Once, OnceLock, TryLockError};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use std::{fmt, fs, io, thread};

#[cfg(test)]
mod tests;

// --- the contract (sdk/wire.ts). The tests check every value here against sdk/contract.json.

const EVENTS_PATH: &str = "/v1/e";
const CONFIG_PATH: &str = "/v1/c";
const RUNTIME: &str = "app";
/// What a batch's `sdk` says when no other SDK (the C one, over this crate) has named itself: this crate's version.
const SDK_ID: &str = concat!("rust/", env!("CARGO_PKG_VERSION"));
const MAX_EVENTS: usize = 100;
const MAX_QUEUE: usize = 500;
/// The most bytes of encoded JSON one batch may take (a browser's keepalive limit; every SDK keeps to it).
const MAX_BATCH_BYTES: usize = 60_000;
/// The most bytes of encoded JSON the saved queue may take, as well as MAX_QUEUE events.
const MAX_QUEUE_BYTES: usize = 1_000_000;
const MAX_MESSAGE: usize = 300;
const MAX_DETAIL: usize = 4000;
const MAX_FIELDS: usize = 16;
const MAX_FIELD_TEXT: usize = 100;
const FLUSH_INTERVAL: Duration = Duration::from_millis(10_000);
/// The longest the timer waits before it tries to send again.
const RETRY_MAX: Duration = Duration::from_secs(5 * 60);
const NEW_SESSION_AFTER_MS: u64 = 5 * 60 * 1000;
const EVENT_TYPES: [&str; 9] = [
	"session_start",
	"session_end",
	"progress",
	"design",
	"error",
	"business",
	"resource",
	"ad",
	"perf",
];
/// The `perf` event names every SDK shares (`PERF_BOOT` and `PERF_MEMORY` in sdk/wire.ts).
const PERF_BOOT: &str = "boot";
const PERF_MEMORY: &str = "memory_mb";
/// How often resident memory is sampled while a session is active.
const MEMORY_INTERVAL: Duration = Duration::from_secs(60);
const NAMED: [&str; 6] = ["progress", "design", "business", "resource", "ad", "perf"];
const STATUS: [(&str, &[&str]); 4] = [
	("progress", &["start", "complete", "fail"]),
	("resource", &["source", "sink"]),
	("ad", &["show", "click", "reward", "fail"]),
	("error", &["info", "warning", "error", "critical"]),
];
const QUEUE_FILE: &str = "mw_q";
const INSTALL_FILE: &str = "mw_id";
const OPT_OUT_FILE: &str = "mw_off";
const CONFIG_FILE: &str = "mw_cfg";
const AB_FILE: &str = "mw_ab";
/// The most an event number may be: JavaScript's largest safe integer, which the server also accepts.
const MAX_SEQ: u64 = 9_007_199_254_740_991;

/// How long `shutdown` waits for the last send.
const SHUTDOWN_WAIT: Duration = Duration::from_secs(2);
/// How long any other request may take.
const REQUEST_WAIT: Duration = Duration::from_secs(30);

/// The OS this was compiled for, as the contract names it.
const PLATFORM: &str = if cfg!(all(target_os = "ios", target_abi = "macabi")) {
	"macos" // Mac Catalyst: the player is at a Mac
} else if cfg!(target_os = "ios") {
	"ios"
} else if cfg!(target_os = "android") {
	"android"
} else if cfg!(target_os = "windows") {
	"windows"
} else if cfg!(target_os = "macos") {
	"macos"
} else if cfg!(target_os = "linux") {
	"linux" // the Steam Deck too
} else if cfg!(target_os = "tvos") {
	"tvos"
} else if cfg!(target_os = "visionos") {
	"visionos"
} else {
	"other"
};

// --- the public API

/// Where the player is in a stage or level.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Progress {
	Start,
	Complete,
	Fail,
}

/// What happened with an ad.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum AdAction {
	Show,
	Click,
	Reward,
	Fail,
}

/// How bad an error is.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Severity {
	Info,
	Warning,
	Error,
	Critical,
}

impl Progress {
	fn as_str(self) -> &'static str {
		match self {
			Self::Start => "start",
			Self::Complete => "complete",
			Self::Fail => "fail",
		}
	}
}
impl AdAction {
	fn as_str(self) -> &'static str {
		match self {
			Self::Show => "show",
			Self::Click => "click",
			Self::Reward => "reward",
			Self::Fail => "fail",
		}
	}
}
impl Severity {
	fn as_str(self) -> &'static str {
		match self {
			Self::Info => "info",
			Self::Warning => "warning",
			Self::Error => "error",
			Self::Critical => "critical",
		}
	}
}

/// What `init` needs. `key` and `version` are required; the rest have defaults. Build it with `Options::new` and set
/// the fields you want to change: the struct is `non_exhaustive`, so a new option never breaks your code.
#[derive(Clone, Debug)]
#[non_exhaustive]
pub struct Options {
	/// The game's public key, from the admin's Setup page. It ships in the game.
	pub key: String,
	/// The game's version, as players have it: letters, digits and `. _ + -`, up to 32 characters.
	pub version: String,
	/// Where your Maywind runs. Required: `init` refuses to start without it.
	pub endpoint: String,
	/// How often queued events are sent. Default 10 seconds.
	pub flush_interval: Duration,
	/// Where the queue, the install id and the cached config are kept. Default: the OS's app-data folder
	/// (`%APPDATA%`, `~/Library/Application Support`, `$XDG_DATA_HOME` or `~/.local/share`), then `maywind/<key>`.
	/// Android has no such folder that a library can find: pass the app's files directory there.
	pub data_dir: Option<PathBuf>,
	/// For a build with a new key: the game's earlier keys, newest first. The first of their folders found becomes the
	/// new key's, unless it has its own already, so players keep their install id and opt-out. Not used with `data_dir`.
	pub previous_keys: Vec<String>,
	/// Sample resident memory every 60 seconds while the game is in front. Default true. It reads `/proc` on Linux
	/// and Android and sends nothing elsewhere (Apple platforms would need the `libc` crate): call `memory` yourself.
	pub memory: bool,
}

impl Options {
	/// The key and the version. Set `endpoint` too, which is also required; everything else has its default.
	pub fn new(key: impl Into<String>, version: impl Into<String>) -> Options {
		Options {
			key: key.into(),
			version: version.into(),
			..Options::default()
		}
	}
}

impl Default for Options {
	fn default() -> Self {
		Self {
			key: String::new(),
			version: String::new(),
			endpoint: String::new(),
			flush_interval: FLUSH_INTERVAL,
			data_dir: None,
			previous_keys: Vec::new(),
			memory: true,
		}
	}
}

/// Why `init` could not start.
#[derive(Debug)]
pub enum InitError {
	/// `key` or `version` is empty.
	MissingKeyOrVersion,
	/// `endpoint` is empty: there is nowhere to send to.
	MissingEndpoint,
	/// No `data_dir` was given and the OS has no app-data folder this library can find (Android).
	NoDataDir,
	/// The data folder could not be made.
	DataDir(io::Error),
}

impl fmt::Display for InitError {
	fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
		match self {
			Self::MissingKeyOrVersion => write!(f, "maywind::init needs key and version"),
			Self::MissingEndpoint => write!(f, "maywind::init needs endpoint, your deployment's address"),
			Self::NoDataDir => write!(
				f,
				"maywind::init needs data_dir on this OS (on Android: the app's files directory)"
			),
			Self::DataDir(e) => write!(f, "maywind could not make its data folder: {e}"),
		}
	}
}

impl std::error::Error for InitError {}

/// A function `on_config` runs. Call `stop` to stop it running.
#[derive(Debug)]
pub struct ConfigListener(u64);

impl ConfigListener {
	pub fn stop(self) {
		with(|c| lock(&c.listeners).retain(|(id, _)| *id != self.0));
	}
}

static SDK: OnceLock<Arc<Core>> = OnceLock::new();
static SDK_NAME: OnceLock<String> = OnceLock::new();

/// Names the SDK a batch says sent it, for the C SDK, which wraps this crate. Set once, before `init`; later calls do
/// nothing. Games using this crate directly never call it.
#[doc(hidden)]
pub fn set_sdk_id(id: &str) {
	let _ = SDK_NAME.set(id.to_string());
}

fn sdk_id() -> &'static str {
	SDK_NAME.get().map_or(SDK_ID, String::as_str)
}
static STARTING: Mutex<()> = Mutex::new(());

/// Starts the SDK: a session, the remote config download, and the thread that sends events. Runs once; later calls
/// do nothing.
pub fn init(options: Options) -> Result<(), InitError> {
	let _one_at_a_time = lock(&STARTING);
	if SDK.get().is_none() {
		let _ = SDK.set(Core::start(options)?);
	}
	Ok(())
}

/// Waits until the first remote config download has finished or failed, at most `timeout`. Returns whether it did.
pub fn wait_ready(timeout: Duration) -> bool {
	SDK.get().is_some_and(|c| c.wait_ready(timeout))
}

/// A remote config value, or `fallback` when the key isn't set, nothing has been downloaded yet, or the value is not
/// of type `T`.
pub fn config<T: DeserializeOwned>(key: &str, fallback: T) -> T {
	SDK.get()
		.and_then(|c| lock(&c.state).values.get(key).cloned())
		.and_then(|v| serde_json::from_value(v).ok())
		.unwrap_or(fallback)
}

/// Runs `f` whenever config values arrive or change, on the SDK's own thread.
pub fn on_config(f: impl Fn() + Send + Sync + 'static) -> ConfigListener {
	let mut out = ConfigListener(0);
	with(|c| {
		let mut ls = lock(&c.listeners);
		let id = ls.last().map_or(1, |(id, _)| id + 1);
		ls.push((id, Arc::new(f)));
		out = ConfigListener(id);
	});
	out
}

/// The A/B variant this install is in, or `None` when the experiment isn't running.
pub fn variant(experiment: &str) -> Option<String> {
	SDK.get().and_then(|c| lock(&c.state).assigned.get(experiment).cloned())
}

/// Sends queued events now and waits for the replies. Failed sends stay queued and are retried later.
pub fn flush() {
	with(|c| c.flush(REQUEST_WAIT));
}

/// Progress through a stage or level. `value` is optional: a score, or seconds taken.
pub fn progress(stage: &str, status: Progress, value: Option<f64>, fields: Option<&Fields>) {
	push(
		Event::new("progress")
			.name(stage)
			.status(status.as_str())
			.value(value)
			.fields(fields),
	);
}

/// A custom event, such as `design("shop:open", None, None)` or `design("boss:damage", Some(120.0), None)`. Names: letters,
/// digits and `_ . : / -`, up to 64 characters.
pub fn design(name: &str, value: Option<f64>, fields: Option<&Fields>) {
	push(Event::new("design").name(name).value(value).fields(fields));
}

/// A real-money purchase. `amount` is in whole currency units (1.99), `currency` an ISO code ("USD"). `place` is
/// optional: "shop", "level_fail".
pub fn purchase(item: &str, amount: f64, currency: &str, place: Option<&str>, fields: Option<&Fields>) {
	let mut e = Event::new("business").name(item).value(Some(amount)).item(place);
	e.currency = Some(currency.to_uppercase());
	push(e.fields(fields));
}

/// In-game currency given to the player, such as `earn("coins", 50.0, Some("level_reward"), None)`.
pub fn earn(currency: &str, amount: f64, from: Option<&str>, fields: Option<&Fields>) {
	push(
		Event::new("resource")
			.name(currency)
			.status("source")
			.value(Some(amount))
			.item(from)
			.fields(fields),
	);
}

/// In-game currency the player spent, such as `spend("coins", 200.0, Some("powerup"), None)`.
pub fn spend(currency: &str, amount: f64, on: Option<&str>, fields: Option<&Fields>) {
	push(
		Event::new("resource")
			.name(currency)
			.status("sink")
			.value(Some(amount))
			.item(on)
			.fields(fields),
	);
}

/// An ad event. `revenue` is optional, in your main currency, if the ad network reports it.
pub fn ad(placement: &str, action: AdAction, network: Option<&str>, revenue: Option<f64>, fields: Option<&Fields>) {
	push(
		Event::new("ad")
			.name(placement)
			.status(action.as_str())
			.value(revenue)
			.item(network)
			.fields(fields),
	);
}

/// An error, cut to 300 characters. It is written to disk at once, so a crash right after doesn't lose it.
pub fn error(message: &str, severity: Severity, fields: Option<&Fields>, detail: Option<&str>) {
	let message = clean_message(message);
	with(|c| {
		c.push(
			Event::new("error")
				.name(&message)
				.status(severity.as_str())
				.fields(fields)
				.detail(detail),
		);
		c.save();
	});
}

/// Opt in to reporting Rust panics as critical errors with a forced backtrace, then running the previous hook.
/// Installs once. Reporting is best effort: a busy SDK lock or failed disk write must not obstruct a panic.
/// The previous hook retains its own behavior. This does not catch native crashes or C++ exceptions.
pub fn capture_panics() {
	static INSTALLED: Once = Once::new();
	// Rust refuses changing hooks from a panicking thread (including from the previous hook).
	if thread::panicking() {
		return;
	}
	INSTALLED.call_once(|| {
		let previous = std::panic::take_hook();
		std::panic::set_hook(Box::new(move |info| {
			if let Some(core) = SDK.get() {
				// Never format a custom panic payload: its Display implementation could panic too.
				let message = info
					.payload()
					.downcast_ref::<&str>()
					.copied()
					.or_else(|| info.payload().downcast_ref::<String>().map(String::as_str))
					.unwrap_or("Rust panic");
				core.report_panic(message);
			}
			previous(info);
		}));
	});
}

/// `true`: stop sending and drop queued events, remembered across launches. `false`: start again.
pub fn opt_out(off: bool) {
	with(|c| c.opt_out(off));
}

/// Whether the player has opted out.
pub fn is_opted_out() -> bool {
	SDK.get().is_some_and(|c| lock(&c.state).opted_out)
}

/// This install's id, sent with every batch: show it where a player can copy it, so they can ask you to erase what
/// this install sent (the game's Setup page in the admin erases an install by it). `None` before `init`; the same while
/// opted out.
pub fn install_id() -> Option<String> {
	SDK.get().map(|c| c.install.clone())
}

/// Call when the game goes to the background or its window loses focus: ends the session, reports frame rate and
/// sends what is queued. The browser tells the TS SDK this by itself; a native game has to say so.
pub fn pause() {
	with(|c| c.pause());
}

/// Call when the game comes back. After more than 5 minutes away, a new session starts and the remote config is
/// downloaded again: `on_config` functions run when it arrives.
pub fn resume() {
	with(|c| c.resume());
}

/// Call when the game can be played (menu shown, first level loaded): sends the milliseconds since `init`, once per
/// session. After a new session starts, the next call measures from that session's start.
pub fn playable() {
	with(|c| c.playable(Instant::now()));
}

/// Reports resident memory in megabytes (one decimal) from the game's own measurement. The SDK also samples it
/// itself every 60 seconds where it can read it; see `Options::memory`.
pub fn memory(mb: f64) {
	push(memory_event(mb));
}

fn memory_event(mb: f64) -> Event {
	Event::new("perf")
		.name(PERF_MEMORY)
		.value(Some((mb * 10.0).round() / 10.0))
}

/// This process's resident memory in MB, where it can be read without a new dependency.
fn resident_mb() -> Option<f64> {
	if cfg!(any(target_os = "linux", target_os = "android")) {
		// VmRSS is in kB whatever the page size, which statm's page count needs libc to learn.
		let status = read_file(Path::new("/proc/self/status"))?;
		let kb: f64 = status
			.lines()
			.find_map(|l| l.strip_prefix("VmRSS:"))?
			.trim()
			.trim_end_matches("kB")
			.trim()
			.parse()
			.ok()?;
		Some(kb / 1024.0)
	} else {
		None
	}
}

/// Call once per frame to report frame rate and the share of slow frames (over 50 ms). Optional.
pub fn frame() {
	with(|c| lock(&c.state).frames.tick(Instant::now()));
}

/// Call before the game exits: ends the session and sends what is queued, waiting at most 2 seconds. Whatever
/// isn't sent by then is sent at the next launch.
pub fn shutdown() {
	with(|c| c.shutdown());
}

/// Named values attached to an event. String control runs are replaced with spaces before cutting.
pub type Fields = BTreeMap<String, FieldValue>;

/// One event field: text, a finite number, or a boolean.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(untagged)]
pub enum FieldValue {
	Str(String),
	Num(f64),
	Bool(bool),
}

// --- events

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
struct Event {
	#[serde(rename = "type")]
	kind: String,
	#[serde(default, skip_serializing_if = "Option::is_none")]
	name: Option<String>,
	#[serde(default, skip_serializing_if = "Option::is_none")]
	status: Option<String>,
	#[serde(default, skip_serializing_if = "Option::is_none")]
	value: Option<f64>,
	#[serde(default, skip_serializing_if = "Option::is_none")]
	item: Option<String>,
	#[serde(default, skip_serializing_if = "Option::is_none")]
	currency: Option<String>,
	#[serde(default, skip_serializing_if = "Option::is_none")]
	fields: Option<Fields>,
	#[serde(default, skip_serializing_if = "Option::is_none")]
	detail: Option<String>,
	// The event's number within its session, set when the event is queued and kept when it is saved and resent.
	#[serde(default, skip_serializing_if = "Option::is_none")]
	n: Option<u64>,
	#[serde(default)]
	ts: u64,
	// The session and version it happened in: kept in the queue, left out of what is sent.
	#[serde(default, skip_serializing_if = "String::is_empty")]
	s: String,
	#[serde(default, skip_serializing_if = "String::is_empty")]
	v: String,
}

impl Event {
	fn detail(mut self, detail: Option<&str>) -> Self {
		self.detail = detail.map(clean_detail).filter(|s| !s.is_empty());
		self
	}
	fn fields(mut self, fields: Option<&Fields>) -> Self {
		self.fields = fields.filter(|f| !f.is_empty()).map(|fields| {
			fields
				.iter()
				.map(|(name, value)| {
					let value = match value {
						FieldValue::Str(text) => {
							let mut control_run = false;
							let cleaned = text.chars().filter_map(|c| {
								let control =
									matches!(c, '\u{0}'..='\u{1f}' | '\u{7f}'..='\u{9f}' | '\u{2028}' | '\u{2029}');
								let keep = !control || !control_run;
								control_run = control;
								keep.then_some(if control { ' ' } else { c })
							});
							FieldValue::Str(cleaned.take(MAX_FIELD_TEXT).collect())
						}
						value => value.clone(),
					};
					(name.clone(), value)
				})
				.collect()
		});
		self
	}
	fn new(kind: &str) -> Self {
		Self {
			kind: kind.into(),
			..Self::default()
		}
	}
	fn name(mut self, name: &str) -> Self {
		self.name = Some(name.into());
		self
	}
	fn status(mut self, status: &str) -> Self {
		self.status = Some(status.into());
		self
	}
	fn value(mut self, value: Option<f64>) -> Self {
		self.value = value;
		self
	}
	fn item(mut self, item: Option<&str>) -> Self {
		self.item = item.map(Into::into);
		self
	}
}

/// Names of events, stages, items and experiments: letters, digits and `_ . : / -`, 1 to 64 characters.
fn is_name(s: &str) -> bool {
	(1..=64).contains(&s.len()) && s.bytes().all(|b| b.is_ascii_alphanumeric() || b"_.:/-".contains(&b))
}

/// Control characters and line separators, which never belong in an error message.
fn is_control(c: char) -> bool {
	matches!(c, '\u{0}'..='\u{1f}' | '\u{7f}'..='\u{9f}' | '\u{2028}' | '\u{2029}')
}

/// JavaScript \s (controls are cleaned before this runs).
fn js_space(c: char) -> bool {
	matches!(c, '\u{9}'..='\u{d}' | ' ' | '\u{a0}' | '\u{1680}' | '\u{2000}'..='\u{200a}' | '\u{2028}' | '\u{2029}' | '\u{202f}' | '\u{205f}' | '\u{3000}' | '\u{feff}')
}

/// What follows a home folder's prefix (`/Users/`, `C:\Users\`), as sdk/wire.ts reads it: the bytes of the folder's
/// name and whether a separator follows it. Before a separator a name is 1 to 64 UTF-16 units of anything but a line
/// break, a separator, a colon, a double quote or a parenthesis; at the end of a path it is 1 to 64 units without
/// whitespace, a separator, a quote or `)`, and a quote, `)`, whitespace or the end of the text follows.
fn home_name(rest: &str, windows: bool) -> Option<(usize, bool)> {
	let sep = |c: char| c == '/' || (windows && c == '\\');
	let run = |excluded: &dyn Fn(char) -> bool| {
		let (mut units, mut bytes) = (0, 0);
		for c in rest.chars() {
			if excluded(c) || units + c.len_utf16() > 64 {
				break;
			}
			units += c.len_utf16();
			bytes += c.len_utf8();
		}
		bytes
	};
	let folder = run(&|c| matches!(c, '\\' | '/' | '\n' | ':' | '"' | '(' | ')'));
	if folder > 0 && rest[folder..].chars().next().is_some_and(sep) {
		return Some((folder, true));
	}
	let quote = |c: char| matches!(c, '\'' | '"' | ')');
	let end = run(&|c| matches!(c, '\\' | '/') || quote(c) || js_space(c));
	let next = rest[end..].chars().next();
	(end > 0 && next.is_none_or(|c| quote(c) || js_space(c))).then_some((end, false))
}

/// `C:\Users\` or `c:/users/`, as sdk/wire.ts matches it.
fn windows_home(s: &str) -> bool {
	let b = s.as_bytes();
	let slash = |c: u8| c == b'/' || c == b'\\';
	b.len() >= 9
		&& b[0].is_ascii_alphabetic()
		&& b[1] == b':'
		&& slash(b[2])
		&& b[3..8].eq_ignore_ascii_case(b"Users")
		&& slash(b[8])
}

/// R2-38, one scan over what follows `://`, as sdk/wire.ts does it. The authority runs to the first `/`; the query
/// starts at the first `?` or `#`. An `@` in the authority at or after that start can't be told apart from an `@` in a
/// query, so all of the URL goes. Otherwise credentials go, through the last `@` of the authority, then the query.
fn redact_url(url: &str) -> std::borrow::Cow<'_, str> {
	let b = url.as_bytes();
	let (mut query, mut at, mut i) = (None, None, 0);
	while i < b.len() && b[i] != b'/' {
		match b[i] {
			b'@' if query.is_some() => return "redacted".into(),
			b'@' => at = Some(i),
			b'?' | b'#' if query.is_none() => query = Some(i),
			_ => {}
		}
		i += 1;
	}
	// No query in the authority: it starts in the path, if anywhere.
	let query = query
		.or_else(|| b[i..].iter().position(|&c| c == b'?' || c == b'#').map(|q| i + q))
		.unwrap_or(b.len());
	url[at.map_or(0, |a| a + 1)..query].into()
}

/// The length of the scheme (`[A-Za-z][A-Za-z0-9+.-]{0,31}`, ASCII only) that `s` starts with, when `://` follows it.
fn scheme_at(s: &str) -> Option<usize> {
	let b = s.as_bytes();
	if !b.first()?.is_ascii_alphabetic() {
		return None;
	}
	let scheme = b
		.iter()
		.take(32)
		.take_while(|b| b.is_ascii_alphanumeric() || b"+.-".contains(b))
		.count();
	s[scheme..].starts_with("://").then_some(scheme)
}

/// Where a URL ends, given the text after its `://`. It runs to whitespace, `)` included, so a `)` can't end it before
/// its query. Before its query, a scheme ends it (R2-39): a URL joined to it or nested in its path starts there and is
/// redacted on its own. After the query nothing splits. The scheme check looks at most 35 bytes ahead: still linear.
fn url_end(rest: &str) -> usize {
	let mut query = false;
	for (i, c) in rest.char_indices() {
		if js_space(c) || (!query && scheme_at(&rest[i..]).is_some()) {
			return i;
		}
		query = query || c == '?' || c == '#';
	}
	rest.len()
}

/// The same bounded scheme and sequential path replacements as sdk/wire.ts.
fn redact_error_text(s: &str) -> String {
	let mut urls = String::new();
	let mut rest = s;
	while !rest.is_empty() {
		if let Some(scheme) = scheme_at(rest) {
			let host = scheme + 3;
			let end = host + url_end(&rest[host..]);
			urls.push_str(&rest[..host]);
			urls.push_str(&redact_url(&rest[host..end]));
			rest = &rest[end..];
			continue;
		}
		let c = rest.chars().next().unwrap();
		urls.push(c);
		rest = &rest[c.len_utf8()..];
	}
	// Each pass sees the previous pass's output, including its replacement separators: file:///C:/Users/, then
	// C:\Users\, then /Users/ and /home/.
	for pass in 0..3 {
		let mut out = String::new();
		let mut rest = urls.as_str();
		while !rest.is_empty() {
			let prefix = match pass {
				0 => (rest.get(..8).is_some_and(|s| s.eq_ignore_ascii_case("file:///")) && windows_home(&rest[8..]))
					.then_some(17),
				1 => windows_home(rest).then_some(9),
				_ => ["/Users/", "/home/"]
					.into_iter()
					.find(|p| rest.starts_with(p))
					.map(str::len),
			};
			if let Some((name, folder)) = prefix.and_then(|p| home_name(&rest[p..], pass < 2)) {
				out.push_str(match (pass, folder) {
					(0, true) => "file://~/",
					(0, false) => "file://~",
					(1, true) => "~\\",
					_ => "~",
				});
				// A Windows folder's separator goes with it; a Unix one stays, as the start of what follows.
				rest = &rest[prefix.unwrap() + name + usize::from(pass < 2 && folder)..];
				continue;
			}
			let c = rest.chars().next().unwrap();
			out.push(c);
			rest = &rest[c.len_utf8()..];
		}
		urls = out;
	}
	urls
}

/// Bound work and discard a truncated token before it can bypass path redaction.
fn bound_error_text(s: &str, limit: usize) -> String {
	let mut chars = s.chars();
	let mut bounded: String = chars.by_ref().take(2 * limit).collect();
	if chars.next().is_some() {
		let end = bounded
			.char_indices()
			.rev()
			.find(|(_, c)| js_space(*c))
			.map_or(0, |(i, c)| i + c.len_utf8());
		bounded.truncate(end);
	}
	bounded
}

fn clean_message(s: &str) -> String {
	let mut control_run = false;
	let text: String = bound_error_text(s, MAX_MESSAGE)
		.chars()
		.filter_map(|c| {
			let control = is_control(c);
			let keep = !control || !control_run;
			control_run = control;
			keep.then_some(if control { ' ' } else { c })
		})
		.collect();
	let cleaned: String = redact_error_text(&text)
		.trim_matches(js_space)
		.chars()
		.take(MAX_MESSAGE)
		.collect();
	// Cleaning dropped a real message (one long token): keep the event, with the stand-in sdk/wire.ts uses.
	if cleaned.is_empty() && s.chars().any(|c| !is_control(c) && !js_space(c)) {
		return MESSAGE_TOO_LONG.to_owned();
	}
	cleaned
}

const MESSAGE_TOO_LONG: &str = "Message too long to keep";

/// Flatten qualified symbols, preferring the trait path in `<Type as Trait>::method`.
fn normalise_symbol(symbol: &str) -> String {
	if !symbol.starts_with('<') {
		return symbol.to_owned();
	}
	let mut depth = 1;
	let mut start = 1;
	for (i, c) in symbol.char_indices().skip(1) {
		if depth == 1 && symbol[i..].starts_with(" as ") {
			start = i + 4;
		}
		if c == '<' {
			depth += 1;
		}
		if c == '>' {
			depth -= 1;
			if depth == 0 {
				return format!("{}{}", &symbol[start..i], &symbol[i + 1..]);
			}
		}
	}
	symbol.to_owned()
}

/// Keep the game's frames after the leading panic/hook machinery, including their source lines.
fn panic_detail(stack: &str) -> &str {
	let mut offset = 0;
	let mut dropping = false;
	for line in stack.split_inclusive('\n') {
		let frame = line
			.trim_start()
			.split_once(": ")
			.filter(|(n, _)| !n.is_empty() && n.bytes().all(|b| b.is_ascii_digit()));
		if let Some((_, symbol)) = frame {
			let symbol = normalise_symbol(symbol);
			let machinery = ["core::", "std::", "alloc::", "rust_begin_unwind", "__rust", "maywind::"]
				.iter()
				.any(|name| symbol.starts_with(name));
			if machinery || matches!(symbol.trim(), "<unknown>" | "unknown") {
				dropping = true;
			} else {
				return &stack[offset..];
			}
		}
		offset += line.len();
	}
	if dropping { "" } else { stack }
}

/// Preserve stack lines and tabs, normalize line endings, then cut by Unicode scalars.
fn clean_detail(s: &str) -> String {
	let bounded = bound_error_text(s, MAX_DETAIL);
	let mut chars = bounded.chars().peekable();
	let cleaned: String = std::iter::from_fn(|| {
		chars.next().map(|c| match c {
			'\r' => {
				if chars.peek() == Some(&'\n') {
					chars.next();
				}
				'\n'
			}
			'\u{2028}' | '\u{2029}' => '\n',
			'\n' | '\t' => c,
			c if is_control(c) => ' ',
			c => c,
		})
	})
	.collect();
	redact_error_text(&cleaned).chars().take(MAX_DETAIL).collect()
}

/// Why the server would refuse this event, or `None` when it is fine: `problem()` in sdk/wire.ts. The server refuses
/// a whole batch for one bad event, so the SDK drops such an event before queueing it.
fn problem(e: &Event) -> Option<&'static str> {
	let kind = e.kind.as_str();
	if !EVENT_TYPES.contains(&kind) {
		return Some("bad event type");
	}
	if e.n.is_some_and(|n| n > MAX_SEQ) {
		return Some("bad n");
	}
	if e.value.is_some_and(|v| !v.is_finite()) {
		return Some("bad value");
	}
	if e.item.as_deref().is_some_and(|i| !is_name(i)) {
		return Some("bad item");
	}
	if NAMED.contains(&kind) && !e.name.as_deref().is_some_and(is_name) {
		return Some("bad name");
	}
	if let Some((_, allowed)) = STATUS.iter().find(|(t, _)| *t == kind) {
		// An error with no status is an "error".
		let ok = (kind == "error" && e.status.is_none()) || e.status.as_deref().is_some_and(|s| allowed.contains(&s));
		if !ok {
			return Some("bad status");
		}
	}
	// JS's trim also takes the byte order mark, which Rust doesn't count as whitespace.
	let blank = |s: &str| s.chars().all(|c| is_control(c) || c.is_whitespace() || c == '\u{feff}');
	if kind == "error" && e.name.as_deref().is_none_or(blank) {
		return Some("bad error message");
	}
	if e.detail.is_some() && kind != "error" {
		return Some("detail is only for errors");
	}
	if kind == "business" {
		if e.value.is_none_or(|v| v < 0.0) {
			return Some("business needs a value >= 0");
		}
		let iso = |c: &str| c.len() == 3 && c.bytes().all(|b| b.is_ascii_uppercase());
		if !e.currency.as_deref().is_some_and(iso) {
			return Some("business needs an ISO 4217 currency");
		}
	}
	if kind == "resource" && e.value.is_none_or(|v| v <= 0.0) {
		return Some("resource needs a value > 0");
	}
	if kind == "perf" && e.value.is_none_or(|v| v < 0.0) {
		return Some("perf needs a value >= 0");
	}
	if let Some(fields) = &e.fields {
		if fields.len() > MAX_FIELDS {
			return Some("too many fields");
		}
		for (name, value) in fields {
			if !is_name(name) {
				return Some("bad field name");
			}
			if matches!(value, FieldValue::Num(n) if !n.is_finite()) {
				return Some("bad field value");
			}
		}
	}
	None
}

/// How many events from the front of the queue go in the next batch: the leading run with one session and one
/// version (the server takes one of each per batch), at most 100, within MAX_BATCH_BYTES. Each item is (session,
/// version, the event's encoded JSON in bytes); `overhead` is the batch's JSON with no events, so k events take
/// overhead, their bytes and k - 1 commas. The first event always goes: one over the budget goes alone.
fn leading_run(queue: &[(&str, &str, usize)], overhead: usize) -> usize {
	let Some(&(s, v, _)) = queue.first() else { return 0 };
	let mut size = overhead;
	let mut n = 0;
	for &(es, ev, bytes) in queue.iter().take(MAX_EVENTS) {
		if (es, ev) != (s, v) {
			break;
		}
		size += bytes + usize::from(n > 0);
		if n > 0 && size > MAX_BATCH_BYTES {
			break;
		}
		n += 1;
	}
	n
}

/// How many of the oldest events to drop so the saved queue keeps within MAX_QUEUE events and MAX_QUEUE_BYTES of
/// encoded JSON (`[`, the events joined by commas, `]`). `bytes` is each event's JSON as saved, oldest first.
fn queue_overflow(bytes: &[usize]) -> usize {
	let mut drop = bytes.len().saturating_sub(MAX_QUEUE);
	let mut size = 1 + bytes[drop..].iter().map(|b| b + 1).sum::<usize>();
	while size > MAX_QUEUE_BYTES {
		size -= bytes[drop] + 1;
		drop += 1;
	}
	drop
}

/// An event's encoded JSON in bytes.
fn json_bytes(e: &Event) -> usize {
	serde_json::to_string(e).map_or(0, |s| s.len())
}

// --- remote config and A/B variants

#[derive(Debug, Default, Deserialize)]
struct Remote {
	#[serde(default)]
	values: Map<String, Value>,
	#[serde(default)]
	experiments: Vec<Experiment>,
}

#[derive(Debug, Deserialize)]
struct Experiment {
	id: String,
	variants: Vec<Variant>,
}

#[derive(Debug, Deserialize)]
struct Variant {
	name: String,
	weight: f64,
	#[serde(default)]
	values: Map<String, Value>,
}

/// FNV-1a: a stable hash, so an install always lands in the same variant without the server knowing who it is.
// ponytail: over UTF-8 bytes where the TS SDK hashes UTF-16 code units. Install and experiment ids are ASCII, where
// the two are the same; the contract's assign cases catch any difference.
fn fnv1a(s: &str) -> u32 {
	s.bytes()
		.fold(2_166_136_261u32, |h, b| (h ^ u32::from(b)).wrapping_mul(16_777_619))
}

/// The variant an install gets: a point on the weights, picked by the hash of install and experiment.
fn variant_for<'a>(install: &str, exp: &'a Experiment) -> Option<&'a Variant> {
	let total: f64 = exp.variants.iter().map(|v| v.weight).sum();
	let mut x = (f64::from(fnv1a(&format!("{install}:{}", exp.id))) / 4_294_967_296.0) * total;
	exp.variants
		.iter()
		.find(|v| {
			x -= v.weight;
			x < 0.0
		})
		.or(exp.variants.first())
}

// --- the SDK's state

/// Frame rate since the game was last paused.
#[derive(Debug, Default)]
struct Frames {
	n: u64,
	slow: u64,
	ms: f64,
	last: Option<Instant>,
}

impl Frames {
	fn tick(&mut self, now: Instant) {
		if let Some(last) = self.last {
			let dt = now.duration_since(last).as_secs_f64() * 1000.0;
			self.n += 1;
			self.ms += dt;
			if dt > 50.0 {
				self.slow += 1;
			}
		}
		self.last = Some(now);
	}
}

#[derive(Debug)]
struct Queued {
	id: u64,
	e: Event,
	/// Its encoded JSON as saved, in bytes.
	bytes: usize,
}

#[derive(Debug, Default)]
struct State {
	queue: Vec<Queued>,
	next_id: u64,
	/// The next event number in this session: 0 at its start, then up by 1 per queued event.
	seq: u64,
	session: String,
	session_start: u64,
	paused_at: Option<u64>,
	opted_out: bool,
	/// The sending thread has a config download to make: the player came back after a long break, or opts back in after
	/// it was skipped.
	config_due: bool,
	values: Map<String, Value>,
	assigned: BTreeMap<String, String>,
	frames: Frames,
	/// When this session started, on the monotonic clock, and whether `boot` has been sent in it.
	boot_start: Option<Instant>,
	boot_sent: bool,
	last_memory: Option<Instant>,
	warned: bool,
	dirty: bool,
	kick: bool,
	/// Failed sends in a row, and flush intervals since the last try.
	failures: u32,
	ticks: u32,
	stopped: bool,
}

type Listener = Arc<dyn Fn() + Send + Sync>;

struct Core {
	key: String,
	version: String,
	endpoint: String,
	flush_interval: Duration,
	memory: bool,
	dir: PathBuf,
	install: String,
	agent: ureq::Agent,
	state: Mutex<State>,
	wake: Condvar,
	ready: Mutex<bool>,
	ready_cv: Condvar,
	sending: Mutex<()>,
	listeners: Mutex<Vec<(u64, Listener)>>,
}

/// A poisoned lock means a game's callback panicked while the SDK held it; the state is still usable.
fn lock<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
	m.lock().unwrap_or_else(|e| e.into_inner())
}

fn with(f: impl FnOnce(&Arc<Core>)) {
	if let Some(c) = SDK.get() {
		f(c);
	}
}

fn push(e: Event) {
	with(|c| c.push(e));
}

/// After how many flush intervals the timer sends again (`retryTicks` in sdk/wire.ts): the next one, or after failed
/// sends in a row the 2nd, 4th, 8th..., at most `RETRY_MAX` later.
fn retry_ticks(failures: u32, interval: Duration) -> u32 {
	let most = RETRY_MAX.as_millis() / interval.as_millis().max(1);
	(1u32 << failures.min(20)).min(most as u32).max(1)
}

fn now_ms() -> u64 {
	SystemTime::now()
		.duration_since(UNIX_EPOCH)
		.map_or(0, |d| d.as_millis() as u64)
}

fn random_id() -> String {
	let mut b = [0u8; 16];
	if getrandom::fill(&mut b).is_err() {
		// ponytail: no OS random source. The time in nanoseconds and the process id are enough to keep installs apart.
		let nanos = SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |d| d.as_nanos());
		b = (nanos ^ (u128::from(std::process::id()) << 64)).to_le_bytes();
	}
	b.iter().map(|x| format!("{x:02x}")).collect()
}

fn default_dir() -> Option<PathBuf> {
	let env = |k: &str| std::env::var_os(k).filter(|v| !v.is_empty()).map(PathBuf::from);
	if cfg!(target_os = "windows") {
		env("APPDATA")
	} else if cfg!(target_os = "android") {
		None
	} else if cfg!(target_vendor = "apple") {
		env("HOME").map(|h| h.join("Library/Application Support"))
	} else {
		env("XDG_DATA_HOME").or_else(|| env("HOME").map(|h| h.join(".local/share")))
	}
}

/// The folder this game's files are kept in: `data_dir`, or `maywind/<key>` under `base`. After a key change an earlier
/// key's folder is renamed to this key's. One that can't be renamed is used where it is: starting afresh would forget
/// the player's opt-out.
fn own_dir(o: &Options, base: Option<PathBuf>) -> Result<PathBuf, InitError> {
	if let Some(dir) = &o.data_dir {
		return Ok(dir.clone());
	}
	let root = base.ok_or(InitError::NoDataDir)?.join("maywind");
	let safe = |key: &str| -> String {
		key.chars()
			.filter(|c| c.is_ascii_alphanumeric() || "_-".contains(*c))
			.collect()
	};
	let dir = root.join(safe(&o.key));
	if dir.exists() {
		return Ok(dir);
	}
	let mut names = o.previous_keys.iter().map(|k| safe(k)).filter(|name| !name.is_empty());
	let Some(old) = names.find_map(|name| Some(root.join(name)).filter(|old| old.is_dir())) else {
		return Ok(dir);
	};
	Ok(if fs::rename(&old, &dir).is_ok() { dir } else { old })
}

/// Writes through a temporary file, so a crash mid-write never leaves a damaged file.
fn write_file(path: &Path, data: &str) {
	let tmp = path.with_extension("tmp");
	if fs::write(&tmp, data).and_then(|()| fs::rename(&tmp, path)).is_err() {
		log::warn!("maywind: could not write {}", path.display());
	}
}

fn read_file(path: &Path) -> Option<String> {
	fs::read_to_string(path).ok()
}

/// A query value, percent-encoded: every byte outside A-Z a-z 0-9 - _ . ~.
fn encode(s: &str) -> String {
	s.bytes()
		.map(|b| match b {
			b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => (b as char).to_string(),
			_ => format!("%{b:02X}"),
		})
		.collect()
}

/// The query of a config request: the key and who is asking (contract: `configQuery`).
fn config_query(key: &str, install: &str, platform: &str, runtime: &str, version: &str) -> String {
	format!(
		"k={}&i={}&p={}&r={}&v={}",
		encode(key),
		encode(install),
		encode(platform),
		encode(runtime),
		encode(version)
	)
}

/// The query of an event post: the key, so the server rate-limits before it reads the body (contract: `eventQuery`).
fn event_query(key: &str) -> String {
	format!("k={}", encode(key))
}

#[derive(Serialize)]
struct Batch<'a> {
	key: &'a str,
	install: &'a str,
	session: &'a str,
	platform: &'static str,
	runtime: &'static str,
	version: &'a str,
	events: Vec<Event>,
	sdk: &'static str,
	#[serde(skip_serializing_if = "Option::is_none")]
	ab: Option<&'a BTreeMap<String, String>>,
}

impl Core {
	/// The normal error/save path can block or call the game's logger. Neither belongs in a panic hook.
	fn report_panic(&self, message: &str) {
		let mut st = match self.state.try_lock() {
			Ok(st) => st,
			Err(TryLockError::Poisoned(e)) => e.into_inner(),
			Err(TryLockError::WouldBlock) => return,
		};
		if st.opted_out || st.next_id == u64::MAX {
			return;
		}
		let message = clean_message(message);
		let message = if message
			.chars()
			.all(|c| is_control(c) || c.is_whitespace() || c == '\u{feff}')
		{
			"Rust panic"
		} else {
			&message
		};
		let stack = std::backtrace::Backtrace::force_capture().to_string();
		let event = Event::new("error")
			.name(message)
			.status("critical")
			.detail(Some(panic_detail(&stack)));
		// This event is valid, so push_locked cannot call the logger. The counter cannot overflow.
		self.push_locked(&mut st, event);
		let events: Vec<&Event> = st.queue.iter().map(|q| &q.e).collect();
		if let Ok(data) = serde_json::to_string(&events) {
			let path = self.dir.join(QUEUE_FILE);
			let tmp = path.with_extension("tmp");
			if fs::write(&tmp, data).and_then(|()| fs::rename(&tmp, &path)).is_ok() {
				st.dirty = false;
			}
		}
	}

	fn start(o: Options) -> Result<Arc<Self>, InitError> {
		let core = Arc::new(Self::open(o)?);
		let worker = Arc::clone(&core);
		thread::Builder::new()
			.name("maywind".into())
			.spawn(move || worker.run())
			.map_err(InitError::DataDir)?;
		Ok(core)
	}

	/// Everything `start` does but the sending thread.
	fn open(o: Options) -> Result<Self, InitError> {
		if o.key.is_empty() || o.version.is_empty() {
			return Err(InitError::MissingKeyOrVersion);
		}
		if o.endpoint.is_empty() {
			return Err(InitError::MissingEndpoint);
		}
		let dir = own_dir(&o, default_dir())?;
		fs::create_dir_all(&dir).map_err(InitError::DataDir)?;
		let install = match read_file(&dir.join(INSTALL_FILE)) {
			Some(id) if !id.trim().is_empty() => id.trim().to_string(),
			_ => {
				let id = random_id();
				write_file(&dir.join(INSTALL_FILE), &id);
				id
			}
		};
		// A damaged queue is dropped: starting empty beats not starting.
		let saved: Vec<Event> = read_file(&dir.join(QUEUE_FILE))
			.and_then(|t| serde_json::from_str(&t).ok())
			.unwrap_or_default();
		let agent: ureq::Agent = ureq::Agent::config_builder()
			.http_status_as_error(false)
			.timeout_global(Some(REQUEST_WAIT))
			.build()
			.into();
		let core = Self {
			key: o.key,
			version: o.version,
			endpoint: o.endpoint.trim_end_matches('/').to_string(),
			flush_interval: o.flush_interval,
			memory: o.memory,
			install,
			agent,
			state: Mutex::new(State {
				opted_out: read_file(&dir.join(OPT_OUT_FILE)).is_some_and(|t| t == "1"),
				queue: saved
					.into_iter()
					.enumerate()
					.map(|(i, e)| Queued {
						id: i as u64,
						bytes: json_bytes(&e),
						e,
					})
					.collect(),
				..State::default()
			}),
			dir,
			wake: Condvar::new(),
			ready: Mutex::new(false),
			ready_cv: Condvar::new(),
			sending: Mutex::new(()),
			listeners: Mutex::new(Vec::new()),
		};
		{
			let mut st = lock(&core.state);
			st.next_id = st.queue.len() as u64;
		}
		if let Some(r) = read_file(&core.dir.join(CONFIG_FILE)).and_then(|t| serde_json::from_str(&t).ok()) {
			core.apply_remote(&r);
		}
		core.start_session(&mut lock(&core.state));
		Ok(core)
	}

	/// The sending thread: the config download, then a send every flush interval or when asked.
	fn run(&self) {
		self.load_config();
		self.flush(REQUEST_WAIT);
		loop {
			let st = lock(&self.state);
			let (mut st, _) = self
				.wake
				.wait_timeout_while(st, self.flush_interval, |s| !s.kick && !s.stopped)
				.unwrap_or_else(|e| e.into_inner());
			if st.stopped {
				return;
			}
			let asked = std::mem::take(&mut st.kick);
			let load = st.config_due && !st.opted_out;
			drop(st);
			if load {
				self.load_config();
			}
			if self.tick() || asked {
				self.flush(REQUEST_WAIT);
			}
			self.tick_memory(Instant::now(), resident_mb);
			self.save();
		}
	}

	/// One flush interval has passed: whether the timer sends now, or waits longer after failed sends.
	fn tick(&self) -> bool {
		let mut st = lock(&self.state);
		st.ticks = st.ticks.saturating_add(1);
		st.ticks >= retry_ticks(st.failures, self.flush_interval)
	}

	/// Sends `boot`, the time since the session started, the first time it is called in a session.
	fn playable(&self, now: Instant) {
		let mut st = lock(&self.state);
		let Some(start) = st.boot_start.filter(|_| !st.boot_sent) else {
			return;
		};
		st.boot_sent = true;
		let ms = now.saturating_duration_since(start).as_secs_f64() * 1000.0;
		let e = Event::new("perf")
			.name(PERF_BOOT)
			.value(Some((ms * 1000.0).round() / 1000.0));
		self.push_locked(&mut st, e);
	}

	/// The timer's memory step: nothing happens when automatic memory is off.
	fn tick_memory(&self, now: Instant, read: impl FnOnce() -> Option<f64>) {
		if self.memory {
			self.sample_memory(now, read);
		}
	}

	/// Queues the process's resident memory once 60 seconds have passed since the last sample, unless paused.
	/// The state lock is not held while reading it (that can be a file read).
	fn sample_memory(&self, now: Instant, read: impl FnOnce() -> Option<f64>) {
		{
			let mut st = lock(&self.state);
			let last = st.last_memory.or(st.boot_start).unwrap_or(now);
			if st.paused_at.is_some() || now.saturating_duration_since(last) < MEMORY_INTERVAL {
				return;
			}
			st.last_memory = Some(now);
		}
		if let Some(mb) = read() {
			self.push(memory_event(mb));
		}
	}

	fn push(&self, e: Event) {
		let mut st = lock(&self.state);
		self.push_locked(&mut st, e);
	}

	fn push_locked(&self, st: &mut State, mut e: Event) {
		if st.opted_out {
			return;
		}
		if let Some(why) = problem(&e) {
			log::warn!("maywind: dropped a {} event: {why} ({e:?})", e.kind);
			return;
		}
		e.n = Some(st.seq);
		st.seq += 1;
		e.ts = now_ms();
		e.s = st.session.clone();
		e.v = self.version.clone();
		let bytes = json_bytes(&e);
		st.queue.push(Queued {
			id: st.next_id,
			e,
			bytes,
		});
		st.next_id += 1;
		// The newest events within MAX_QUEUE and MAX_QUEUE_BYTES: the oldest matter least.
		let sizes: Vec<usize> = st.queue.iter().map(|q| q.bytes).collect();
		st.queue.drain(..queue_overflow(&sizes));
		st.dirty = true;
	}

	fn start_session(&self, st: &mut State) {
		st.session = random_id();
		st.seq = 0;
		st.session_start = now_ms();
		st.boot_start = Some(Instant::now());
		st.boot_sent = false;
		self.push_locked(st, Event::new("session_start"));
	}

	fn save(&self) {
		let mut st = lock(&self.state);
		self.save_locked(&mut st);
	}

	fn save_locked(&self, st: &mut State) {
		if !st.dirty {
			return;
		}
		st.dirty = false;
		let events: Vec<&Event> = st.queue.iter().map(|q| &q.e).collect();
		write_file(
			&self.dir.join(QUEUE_FILE),
			&serde_json::to_string(&events).unwrap_or_else(|_| "[]".into()),
		);
	}

	fn wait_ready(&self, timeout: Duration) -> bool {
		let ready = lock(&self.ready);
		let (ready, _) = self
			.ready_cv
			.wait_timeout_while(ready, timeout, |r| !*r)
			.unwrap_or_else(|e| e.into_inner());
		*ready
	}

	/// The request carries the install id, so there is none for a player who opted out.
	fn load_config(&self) {
		let skip = {
			let mut st = lock(&self.state);
			st.config_due = st.opted_out;
			st.opted_out
		};
		let query = config_query(&self.key, &self.install, PLATFORM, RUNTIME, &self.version);
		let url = format!("{}{CONFIG_PATH}?{query}", self.endpoint);
		let get = || self.agent.get(&url).call().ok().filter(|r| r.status() == 200);
		let got = if skip { None } else { get() };
		if let Some(text) = got.and_then(|mut r| r.body_mut().read_to_string().ok()) {
			if let Ok(remote) = serde_json::from_str::<Remote>(&text) {
				write_file(&self.dir.join(CONFIG_FILE), &text);
				self.apply_remote(&remote);
			}
		}
		// Offline: the cached copy stays.
		*lock(&self.ready) = true;
		self.ready_cv.notify_all();
	}

	fn apply_remote(&self, r: &Remote) {
		{
			let mut st = lock(&self.state);
			st.values = r.values.clone();
			st.assigned.clear();
			for exp in &r.experiments {
				if let Some(v) = variant_for(&self.install, exp) {
					st.assigned.insert(exp.id.clone(), v.name.clone());
					st.values.extend(v.values.clone());
				}
			}
		}
		// Outside the lock, so a listener can read config.
		let listeners: Vec<Listener> = lock(&self.listeners).iter().map(|(_, f)| Arc::clone(f)).collect();
		for f in listeners {
			if std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| f())).is_err() {
				log::error!("maywind: an on_config function panicked");
			}
		}
	}

	/// Sends the queue, a batch at a time, until it is empty or a send fails. A batch the server refuses for good
	/// (4xx) is dropped; one it can't take now (5xx, 429, offline) stays for the next try.
	fn flush(&self, wait: Duration) {
		let _one_at_a_time = lock(&self.sending);
		lock(&self.state).ticks = 0;
		loop {
			let (ids, body, ab) = {
				let st = lock(&self.state);
				if st.opted_out || st.queue.is_empty() {
					return;
				}
				let head = &st.queue[..st.queue.len().min(MAX_EVENTS)];
				let mut events: Vec<Event> = head
					.iter()
					.map(|q| Event {
						s: String::new(),
						v: String::new(),
						..q.e.clone()
					})
					.collect();
				let first = &st.queue[0].e;
				let ab = serde_json::to_string(&st.assigned).unwrap_or_default();
				let report_ab = ab != "{}" && read_file(&self.dir.join(AB_FILE)).as_deref() != Some(ab.as_str());
				let batch = Batch {
					key: &self.key,
					install: &self.install,
					session: &first.s,
					platform: PLATFORM,
					runtime: RUNTIME,
					version: &first.v,
					events: Vec::new(),
					sdk: sdk_id(),
					ab: report_ab.then_some(&st.assigned),
				};
				let overhead = serde_json::to_string(&batch).map_or(0, |s| s.len());
				let keys: Vec<(&str, &str, usize)> = head
					.iter()
					.zip(&events)
					.map(|(q, e)| (q.e.s.as_str(), q.e.v.as_str(), json_bytes(e)))
					.collect();
				let n = leading_run(&keys, overhead);
				events.truncate(n);
				let batch = Batch { events, ..batch };
				let ids: Vec<u64> = st.queue[..n].iter().map(|q| q.id).collect();
				(
					ids,
					serde_json::to_string(&batch).unwrap_or_default(),
					report_ab.then_some(ab),
				)
			};
			let sent = self
				.agent
				.post(format!("{}{EVENTS_PATH}?{}", self.endpoint, event_query(&self.key)))
				.config()
				.timeout_global(Some(wait))
				.build()
				.header("content-type", "text/plain")
				.send(body.as_str());
			let Ok(mut res) = sent else {
				lock(&self.state).failures += 1;
				return; // offline: keep the queue
			};
			let status = res.status().as_u16();
			if status >= 500 || status == 429 {
				lock(&self.state).failures += 1;
				return; // retry later
			}
			let mut st = lock(&self.state);
			st.failures = 0;
			// Sent, or refused for good. Matched by id: events may have been dropped from the front meanwhile.
			st.queue.retain(|q| !ids.contains(&q.id));
			st.dirty = true;
			// A refusal is nearly always a setup mistake (wrong key, odd version string): say so once.
			if !(200..300).contains(&status) && !st.warned {
				st.warned = true;
				let why = res.body_mut().read_to_string().unwrap_or_else(|_| status.to_string());
				log::warn!("maywind: the server refused events: {why}");
			}
			if let (Some(ab), true) = (ab, (200..300).contains(&status)) {
				write_file(&self.dir.join(AB_FILE), &ab);
			}
			self.save_locked(&mut st);
		}
	}

	fn opt_out(&self, off: bool) {
		let mut st = lock(&self.state);
		if off {
			st.opted_out = true;
			st.queue.clear();
			let _ = fs::remove_file(self.dir.join(QUEUE_FILE)); // first, so a nearly full disk has room for the choice
			write_file(&self.dir.join(OPT_OUT_FILE), "1");
		} else if st.opted_out {
			st.opted_out = false;
			let _ = fs::remove_file(self.dir.join(OPT_OUT_FILE));
			self.start_session(&mut st);
			st.kick = true; // the sending thread makes the config download the start skipped
			self.wake.notify_all();
		}
	}

	fn pause(&self) {
		self.record_pause();
		lock(&self.state).kick = true;
		self.wake.notify_all();
	}

	/// The session's end and its frame rate, queued and saved.
	fn record_pause(&self) {
		let mut st = lock(&self.state);
		if st.paused_at.is_some() {
			return;
		}
		let now = now_ms();
		st.paused_at = Some(now);
		let f = std::mem::take(&mut st.frames);
		// Frame rate over the stretch the game was in front, once there is about a second of it.
		if f.n >= 60 {
			let round = |x: f64| (x * 1000.0).round() / 1000.0;
			let fps = Event::new("perf")
				.name("fps")
				.value(Some(round(f.n as f64 * 1000.0 / f.ms)));
			let slow = Event::new("perf")
				.name("slow_frames")
				.value(Some(round(f.slow as f64 / f.n as f64 * 100.0)));
			self.push_locked(&mut st, fps);
			self.push_locked(&mut st, slow);
		}
		let length = now.saturating_sub(st.session_start) as f64;
		self.push_locked(&mut st, Event::new("session_end").value(Some(length)));
		self.save_locked(&mut st);
	}

	fn resume(&self) {
		let mut st = lock(&self.state);
		if let Some(at) = st.paused_at.take() {
			if now_ms().saturating_sub(at) > NEW_SESSION_AFTER_MS {
				self.start_session(&mut st);
				st.config_due = true;
				st.kick = true;
				self.wake.notify_all();
			}
		}
	}

	fn shutdown(&self) {
		lock(&self.state).stopped = true;
		self.wake.notify_all();
		self.record_pause();
		// The thread may be in the middle of a send: wait for it, then send the rest, 2 seconds in all. Whatever is
		// left is saved for the next launch.
		let deadline = Instant::now() + SHUTDOWN_WAIT;
		while Instant::now() < deadline {
			if self.sending.try_lock().is_ok() {
				self.flush(deadline.saturating_duration_since(Instant::now()));
				break;
			}
			thread::sleep(Duration::from_millis(10));
		}
		self.save();
	}
}
