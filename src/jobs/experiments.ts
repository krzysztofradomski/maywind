// The daily experiment review: a running experiment whose plan says auto "stop" or "rollout" is put to a person once
// the verdict is clear, so a finished test doesn't keep half the players on the worse variant unnoticed. It never
// stops or publishes anything itself: a verdict rests on the assignments and events game clients send, which any
// holder of the game's public key can forge. Under "rollout" a winner is proposed for rolling out; every other answer
// is proposed for stopping. A guardrail hurt or a broken split asks for a look. Each notice is given once per
// experiment and state, and audited as "system".
// The job runner (src/jobs.ts) runs it daily from 04:00 UTC, one game per tick.

import { audit } from "../audit.ts";
import { type Experiment, healLive, listExperiments } from "../config.ts";
import type { Verdict } from "../explain.ts";
import { judgeExperiments, newInstallsPerDay } from "../metrics.ts";
import { notifyExperimentAlerts } from "./alerts.ts";

/** Tells the people who look after a game's experiments that one needs them. */
type Notify = (env: Env, projectId: string, text: string) => Promise<void>;

/** Notices one run may give; the rest wait for the next day's run. The review shares a tick with the other jobs
 *  (src/jobs.ts), so a run spends at most 14 D1 queries (src/jobs.ts budgets 17): 1 list + 1 new installs + 1 read of the reporting currency
 *  with its rates + 1 batch of every experiment's results + 1 notices read, writing a live config left behind again (3),
 *  and one notice (4: the experiment alerts' channels, the From address, the deliveries' records, the audit entry),
 *  sent to at most 3 channels.
 *  ponytail: a second clear answer on the same day waits a day; the paid plan's 1000 queries a tick would lift it. */
const NOTICES_PER_RUN = 1;

/** Verdicts no one should act on unseen. */
const ATTENTION: readonly Verdict["state"][] = ["guardrail", "broken_split"];

/** Reviews the game's running experiments with auto set in their plan, as of `now`, and writes a live config a failed
 *  KV write left behind D1 again. A proposal, a guardrail or a broken split goes to `notify` (by default the channels
 *  of the game's experiment alerts) once per experiment and state. One experiment failing leaves the others to run.
 *  Returns the number of notices given. */
export async function reviewExperiments(
	env: Env,
	projectId: string,
	now: number,
	notify: Notify = notifyExperimentAlerts,
): Promise<number> {
	const all = await listExperiments(env.DB, projectId);
	const auto = all.filter((e) => e.status === "running" && e.plan && e.plan.auto !== "off");
	const actions = auto.length ? await review(env, projectId, auto, now, notify) : 0;
	// A live config a failed KV write left behind D1 (after a member's rollout or stop) is put right.
	try {
		await healLive(env.DB, env.KEYS, projectId, all);
	} catch (error) {
		failed(projectId, null, error);
	}
	return actions;
}

async function review(env: Env, projectId: string, auto: Experiment[], now: number, notify: Notify): Promise<number> {
	let judged: { e: Experiment; verdict: Verdict }[] = [];
	try {
		judged = await judgeExperiments(env.DB, projectId, auto, await newInstallsPerDay(env.DB, projectId, now), now);
	} catch (error) {
		failed(projectId, null, error);
	}
	const needy = judged.filter((j) => ATTENTION.includes(j.verdict.state) || proposes(j.e, j.verdict));
	const told = needy.length
		? await noticesSince(env.DB, projectId, Math.min(...needy.map((j) => j.e.started_at ?? 0)))
		: new Set<string>();

	let actions = 0;
	let notices = 0;
	for (const { e, verdict } of judged) {
		try {
			const proposal = proposes(e, verdict);
			if (!proposal && !ATTENTION.includes(verdict.state)) continue;
			if (told.has(noticeKey(e.id, verdict.state)) || notices >= NOTICES_PER_RUN) continue;
			notices++;
			const would = e.plan?.auto === "rollout" ? "roll out" : "stop";
			await notify(
				env,
				projectId,
				proposal === "rollout"
					? `Experiment “${e.name}” (${e.id}) has a winner, ${verdict.variant}: ${verdict.sentence} Roll it out from the Experiments page.`
					: proposal === "stop"
						? `Experiment “${e.name}” (${e.id}) has an answer: ${verdict.sentence} Stop it from the Experiments page.`
						: `Experiment “${e.name}” (${e.id}) won't ${would} on its own: ${verdict.sentence}`,
			);
			await audit(
				env.DB,
				"system",
				proposal ? `experiment.${proposal}_proposed` : "experiment.needs_attention",
				projectId,
				e.id,
				{ state: verdict.state, variant: verdict.variant },
			);
			actions++;
		} catch (error) {
			failed(projectId, e, error);
		}
	}
	return actions;
}

/** What a clear answer is put to a member for: rolling out a winner under auto "rollout", else stopping the test. */
const proposes = (e: Experiment, verdict: Verdict): "rollout" | "stop" | null =>
	verdict.state === "winner" && verdict.variant && e.plan?.auto === "rollout"
		? "rollout"
		: verdict.state === "winner" || verdict.state === "loser" || verdict.state === "no_difference"
			? "stop"
			: null;

const noticeKey = (experiment: string, state: string) => `${experiment}\n${state}`;

// The notices already given: the audit log is the record, so no table or column is added for it. Read from the
// earliest start among the experiments asking, through the audit log's (game, ts) index.
async function noticesSince(db: D1Database, projectId: string, since: number): Promise<Set<string>> {
	const { results } = await db
		.prepare(
			"SELECT target, json_extract(detail, '$.state') AS state FROM audit WHERE game = ? AND ts >= ? AND action IN ('experiment.needs_attention', 'experiment.rollout_proposed', 'experiment.stop_proposed')",
		)
		.bind(projectId, since)
		.all<{ target: string | null; state: string | null }>();
	return new Set(results.map((r) => noticeKey(r.target ?? "", r.state ?? "")));
}

function failed(projectId: string, e: Experiment | null, error: unknown) {
	console.error(
		JSON.stringify({
			message: "experiment review error",
			game: projectId,
			experiment: e?.id ?? null,
			error: String(error),
		}),
	);
}
