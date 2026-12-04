// Every call in the API table of sdk/contract.json, through maywind.hpp, and the binding under it: strings across the
// boundary, optional numbers, typed config, the callback. The behaviour is the Rust SDK's, tested there.
// test/unit/contract.test.ts checks this file names each call.
#undef NDEBUG
#include <cassert>
#include <chrono>
#include <cstdlib>
#include <filesystem>
#include <fstream>
#include <iterator>
#include <string>

#include "maywind.hpp"

int main() {
	// Calls before init do nothing.
	maywind::design("too_early");
	assert(!maywind::wait_ready(std::chrono::milliseconds(0)));
	assert(maywind::config("speed", 1.5) == 1.5);

	assert(!maywind::init("", "1.0.0"));
	auto dir = std::filesystem::temp_directory_path() / ("maywind-cpp-api-" + std::to_string(std::rand()));
	// Nothing listens there: everything stays queued.
	assert(maywind::init("pk_api", "1.0.0", "http://127.0.0.1:9", dir.string()));
	assert(maywind::init("pk_other", "9.9.9"));  // ignored
	assert(maywind::wait_ready(std::chrono::seconds(10)));  // a failed download counts as done

	maywind::Fields fields;
	fields.str("hero", "mage").num("lvl", 3).boolean("boss", true);
	auto moved = std::move(fields);
	maywind::progress("level-1", maywind::Progress::Start, std::nullopt, &moved);
	maywind::progress("level-1", maywind::Progress::Complete, 980, &moved);
	maywind::design("shop:open", std::nullopt, &moved);
	maywind::design("boss:damage", 120, &moved);
	maywind::purchase("coin_pack", 1.99, "usd", "shop", &moved);
	maywind::earn("coins", 50, "level_reward", &moved);
	maywind::spend("coins", 20, std::nullopt, &moved);
	maywind::ad("level_end", maywind::AdAction::Reward, "admob", 0.01, &moved);
	maywind::error("Boss fight crashed", maywind::Severity::Critical, &moved);

	moved.str("hero", "changed");
	maywind::Fields bad;
	bad.str("bad key", "x");
	maywind::design("refused", std::nullopt, &bad);
	maywind::error("saved");
	std::ifstream saved(dir / "mw_q");
	std::string queue((std::istreambuf_iterator<char>(saved)), std::istreambuf_iterator<char>());
	size_t count = 0, pos = 0;
	while ((pos = queue.find("\"fields\":{\"boss\":true,\"hero\":\"mage\",\"lvl\":3.0}", pos)) != std::string::npos) { ++count; ++pos; }
	assert(count == 9);
	assert(queue.find("refused") == std::string::npos);

	// Typed config: nothing has arrived, so every fallback comes back as it went in.
	assert(maywind::config("missing", 2.5) == 2.5);
	assert(maywind::config("missing", 7) == 7);
	assert(maywind::config("missing", int64_t{1} << 40) == int64_t{1} << 40);
	assert(maywind::config("missing", true) == true);
	assert(maywind::config("missing", "text") == "text");
	assert(maywind::config("missing", std::string("text")) == "text");
	assert(maywind_config_string("missing", nullptr, 0) == 0);
	assert(!maywind::variant("nothing_running"));
	char small[1] = {'x'};
	assert(maywind_variant("nothing_running", small, sizeof small) == 0 && small[0] == 'x');

	auto listener = maywind::on_config([] {});
	listener.stop();

	maywind::frame();
	maywind::pause();
	maywind::resume();
	maywind::flush();
	assert(!maywind::is_opted_out());
	maywind::opt_out(true);
	assert(maywind::is_opted_out());
	maywind::opt_out(false);
	maywind::shutdown();
	assert(std::filesystem::exists(dir / "mw_q"));  // what couldn't be sent waits on disk
	std::filesystem::remove_all(dir);
	return 0;
}
