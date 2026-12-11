// Maywind for C++17: game analytics, remote config and A/B tests, for a Maywind server you run yourself.
//
// A header-only wrapper over the C ABI in maywind.h (the Rust SDK, linked as libmaywind_c), which is a port of the
// TypeScript SDK. Names follow the Rust SDK.
//
//   maywind::init("pk_...", "1.0.0", "https://your-maywind.example");
//   maywind::progress("level-3", maywind::Progress::Complete, score);
//   maywind::design("shop:open");
//   maywind::purchase("coin_pack", 1.99, "USD");
//   maywind::earn("coins", 50, "level_reward");
//   maywind::spend("coins", 200, "powerup");
//   maywind::ad("level_end", maywind::AdAction::Show, "admob", 0.01);
//   maywind::error("Boss fight crashed", maywind::Severity::Critical);
//   double speed = maywind::config("level6_wind_speed", 1.0);  // double, int, int64_t, bool, std::string
//   maywind::on_config([] { reload_settings(); });  // runs on the SDK's thread
//   std::optional<std::string> v = maywind::variant("level6_difficulty");
//   maywind::playable();  // the game can be played: sends the time since init, once per session
//   maywind::memory(412.5); // resident memory in MB (also sampled every 60 seconds on Linux and Android)
//   maywind::frame();     // once per frame, optional
//   maywind::pause();     // background or lost focus
//   maywind::resume();
//   maywind::shutdown();  // before exit, at most 2 seconds
#ifndef MAYWIND_HPP
#define MAYWIND_HPP

#include <chrono>
#include <memory>
#include <cstdint>
#include <functional>
#include <optional>
#include <string>
#include <vector>

#include "maywind.h"

namespace maywind {

enum class Progress { Start = MAYWIND_START, Complete = MAYWIND_COMPLETE, Fail = MAYWIND_FAIL };
enum class AdAction { Show = MAYWIND_AD_SHOW, Click = MAYWIND_AD_CLICK, Reward = MAYWIND_AD_REWARD, Fail = MAYWIND_AD_FAIL };
enum class Severity { Info = MAYWIND_INFO, Warning = MAYWIND_WARNING, Error = MAYWIND_ERROR, Critical = MAYWIND_CRITICAL };

/// Owned, movable event fields. Setters replace existing names and return this builder.
class Fields {
  public:
	Fields() : fields_(maywind_fields_new(), maywind_fields_free) {}
	Fields &str(const std::string &name, const std::string &value) {
		maywind_fields_str(fields_.get(), name.c_str(), value.c_str()); return *this;
	}
	Fields &num(const std::string &name, double value) {
		maywind_fields_num(fields_.get(), name.c_str(), value); return *this;
	}
	Fields &boolean(const std::string &name, bool value) {
		maywind_fields_bool(fields_.get(), name.c_str(), value); return *this;
	}
	const maywind_fields *get() const { return fields_.get(); }

  private:
	std::unique_ptr<maywind_fields, decltype(&maywind_fields_free)> fields_;
};

namespace detail {
inline const char *or_null(const std::optional<std::string> &s) { return s ? s->c_str() : nullptr; }
inline const double *or_null(const std::optional<double> &v) { return v ? &*v : nullptr; }
// A string the C side writes into a buffer: asked once for its size, then read.
template <typename F> std::optional<std::string> read(F f) {
	size_t need = f(nullptr, 0);
	if (need == 0) return std::nullopt;
	std::vector<char> buf(need);
	f(buf.data(), buf.size());
	return std::string(buf.data());
}
}  // namespace detail

/// Starts the SDK. False when key or version is missing or the data folder can't be made. An empty endpoint or
/// data_dir means the default.
inline bool init(const std::string &key, const std::string &version, const std::string &endpoint = "",
				 const std::string &data_dir = "") {
	return maywind_init(key.c_str(), version.c_str(), endpoint.c_str(), data_dir.c_str()) == 0;
}

/// For a build with a new key: names one of the game's earlier keys, so players keep their install id and opt-out.
/// Call it before init, once per key, newest first. Not used with a data_dir.
inline void add_previous_key(const std::string &key) { maywind_add_previous_key(key.c_str()); }

/// Waits until the first remote config download has finished or failed. Returns whether it did in time.
inline bool wait_ready(std::chrono::milliseconds timeout) {
	return maywind_wait_ready(static_cast<uint64_t>(timeout.count()));
}

inline void progress(const std::string &stage, Progress status, std::optional<double> value = std::nullopt, const Fields *fields = nullptr) {
	maywind_progress(stage.c_str(), static_cast<int>(status), detail::or_null(value), fields ? fields->get() : nullptr);
}
inline void design(const std::string &name, std::optional<double> value = std::nullopt, const Fields *fields = nullptr) {
	maywind_design(name.c_str(), detail::or_null(value), fields ? fields->get() : nullptr);
}
inline void purchase(const std::string &item, double amount, const std::string &currency,
					 std::optional<std::string> place = std::nullopt, const Fields *fields = nullptr) {
	maywind_purchase(item.c_str(), amount, currency.c_str(), detail::or_null(place), fields ? fields->get() : nullptr);
}
inline void earn(const std::string &currency, double amount, std::optional<std::string> from = std::nullopt, const Fields *fields = nullptr) {
	maywind_earn(currency.c_str(), amount, detail::or_null(from), fields ? fields->get() : nullptr);
}
inline void spend(const std::string &currency, double amount, std::optional<std::string> on = std::nullopt, const Fields *fields = nullptr) {
	maywind_spend(currency.c_str(), amount, detail::or_null(on), fields ? fields->get() : nullptr);
}
inline void ad(const std::string &placement, AdAction action, std::optional<std::string> network = std::nullopt,
			   std::optional<double> revenue = std::nullopt, const Fields *fields = nullptr) {
	maywind_ad(placement.c_str(), static_cast<int>(action), detail::or_null(network), detail::or_null(revenue), fields ? fields->get() : nullptr);
}
inline void error(const std::string &message, Severity severity = Severity::Error, const Fields *fields = nullptr,
				  std::optional<std::string> stack = std::nullopt) {
	maywind_error(message.c_str(), static_cast<int>(severity), fields ? fields->get() : nullptr, detail::or_null(stack));
}

/// A remote config value, or `fallback` when the key isn't set, nothing has arrived yet, or it is another type.
inline double config(const std::string &key, double fallback) {
	maywind_config_double(key.c_str(), &fallback);
	return fallback;
}
inline int64_t config(const std::string &key, int64_t fallback) {
	maywind_config_int(key.c_str(), &fallback);
	return fallback;
}
inline int config(const std::string &key, int fallback) {
	int64_t v = fallback;
	return maywind_config_int(key.c_str(), &v) ? static_cast<int>(v) : fallback;
}
inline bool config(const std::string &key, bool fallback) {
	maywind_config_bool(key.c_str(), &fallback);
	return fallback;
}
inline std::string config(const std::string &key, const std::string &fallback) {
	auto got = detail::read([&](char *out, size_t cap) { return maywind_config_string(key.c_str(), out, cap); });
	return got ? *got : fallback;
}
inline std::string config(const std::string &key, const char *fallback) { return config(key, std::string(fallback)); }

/// The function `on_config` runs. It runs until `stop` is called; dropping this doesn't stop it.
class ConfigListener {
  public:
	explicit ConfigListener(uint64_t id) : id_(id) {}
	void stop() const { maywind_config_listener_stop(id_); }

  private:
	uint64_t id_;
};

/// Runs `f` whenever config values arrive or change, on the SDK's thread.
// ponytail: the function is never freed, not even after stop(): a call may be under way on the SDK's thread when
// stop() returns. One small leak per listener; free it after a quiet period if a game makes listeners by the thousand.
inline ConfigListener on_config(std::function<void()> f) {
	auto *held = new std::function<void()>(std::move(f));
	auto call = [](void *user) { (*static_cast<std::function<void()> *>(user))(); };
	return ConfigListener(maywind_on_config(call, held));
}

/// The A/B variant this install is in, or nothing when the experiment isn't running.
inline std::optional<std::string> variant(const std::string &experiment) {
	return detail::read([&](char *out, size_t cap) { return maywind_variant(experiment.c_str(), out, cap); });
}

/// Opt in to Rust panic reporting; this does not catch C++ exceptions or native crashes.
inline void capture_panics() { maywind_capture_panics(); }

inline void flush() { maywind_flush(); }
inline void opt_out(bool off = true) { maywind_opt_out(off); }
inline bool is_opted_out() { return maywind_is_opted_out(); }
/// This install's id, sent with every batch, for a player asking you to erase what it sent; nothing before init.
inline std::optional<std::string> install_id() {
	return detail::read([](char *out, size_t cap) { return maywind_install_id(out, cap); });
}
inline void pause() { maywind_pause(); }
inline void resume() { maywind_resume(); }
inline void frame() { maywind_frame(); }
inline void playable() { maywind_playable(); }
inline void memory(double mb) { maywind_memory(mb); }
/// Turns the 60-second memory sampling on (the default) or off. Call it before init: after it, this has no effect.
/// Call memory() occasionally (for example per level), not every frame.
inline void set_auto_memory(bool on) { maywind_set_auto_memory(on); }
inline void shutdown() { maywind_shutdown(); }

}  // namespace maywind

#endif  // MAYWIND_HPP
