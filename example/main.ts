// The example page's script: a tiny "game" whose buttons call the SDK. The build compiles it to main.js next to
// the page and points this import at the SDK file the Worker serves (/sdk/maywind.js).
import * as maywind from "../sdk/maywind.ts";

maywind.init({ key: "pk_demo", version: "1.1.1", endpoint: location.origin, flushInterval: 3000 });
maywind.onConfig(() =>
	log(
		`config: daily_reward_coins = ${maywind.config("daily_reward_coins", 100)}, variant = ${maywind.variant("level6_difficulty")}`,
	),
);
window.addEventListener("error", (e) => maywind.error(e.message));

let level = 1;
const $ = (id: string) => document.getElementById(id) as HTMLElement;
function log(s: string) {
	$("log").textContent = `${new Date().toLocaleTimeString()} ${s}\n${$("log").textContent}`;
}
const opt = () => {
	$("opt").textContent = maywind.isOptedOut() ? "Opt back in" : "Opt out";
};
opt();

const stage = () => `level-${String(level).padStart(2, "0")}`;
$("start").onclick = () => {
	maywind.progress(stage(), "start");
	log(`progress ${stage()} start`);
};
$("win").onclick = () => {
	maywind.progress(stage(), "complete", 1200);
	maywind.earn("coins", 60, "level_reward");
	log(`progress ${stage()} complete, earned 60 coins`);
	level += 1;
	$("level").textContent = String(level);
};
$("lose").onclick = () => {
	maywind.progress(stage(), "fail");
	log(`progress ${stage()} fail`);
};
$("buy").onclick = () => {
	maywind.purchase("coin_pack_small", 1.99, "USD", "shop");
	maywind.spend("coins", 200, "powerup");
	log("purchase coin_pack_small 1.99 USD, spent 200 coins");
};
$("crash").onclick = () => {
	setTimeout(() => {
		throw new Error("Example crash from the crash button");
	});
	log("error thrown");
};
$("flush").onclick = async () => {
	await maywind.flush();
	log("flushed");
};
$("opt").onclick = () => {
	maywind.optOut(!maywind.isOptedOut());
	opt();
	log(maywind.isOptedOut() ? "opted out" : "opted in");
};
