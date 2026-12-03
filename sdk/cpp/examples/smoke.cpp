// A game's whole life in a few lines, for test/e2e/native.test.ts: it sends to the Maywind at MAYWIND_ENDPOINT with
// the key MAYWIND_KEY, keeping its files in MAYWIND_DIR, and prints the variant it got.
#include <chrono>
#include <cstdlib>
#include <iostream>

#include "maywind.hpp"

int main() {
	auto env = [](const char *k) {
		const char *v = std::getenv(k);
		return std::string(v ? v : "");
	};
	if (!maywind::init(env("MAYWIND_KEY"), "2.0.0-cpp", env("MAYWIND_ENDPOINT"), env("MAYWIND_DIR"))) return 1;
	maywind::wait_ready(std::chrono::seconds(10));
	maywind::progress("level-1", maywind::Progress::Complete, 980);
	maywind::design("smoke:cpp");
	maywind::purchase("coin_pack", 1.99, "USD", "shop");
	maywind::earn("coins", 50, "level_reward");
	maywind::spend("coins", 20, "powerup");
	maywind::ad("level_end", maywind::AdAction::Show, "admob", 0.01);
	maywind::error("Smoke test error", maywind::Severity::Warning);
	std::cout << "variant=" << maywind::variant("smoke_test").value_or("") << "\n";
	std::cout << "speed=" << maywind::config("speed", 0.0) << "\n";
	maywind::shutdown();
	return 0;
}
