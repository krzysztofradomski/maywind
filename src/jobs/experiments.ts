// The daily experiment review: a running experiment whose plan says auto "stop" or "rollout" acts on its own once the
// verdict is clear, so a finished test doesn't keep half the players on the worse variant until someone looks. It never
// acts when the answer can't be trusted as it stands (a guardrail hurt, a broken split): it asks for a person instead,
// once per experiment and state. Every action is audited with the actor "system".
// The job runner (src/jobs.ts) runs it daily from 04:00 UTC, one game per tick.

import { audit } from "../audit.ts";
import {
	commitRollout,
	type Experiment,
	getConfig,
	healLive,
	listExperiments,
	publishLive,
	saveExperiment,
} from "../config.ts";
import type { Verdict } from "../explain.ts";
import { judgeExperiments, newInstallsPerDay } from "../metrics.ts";
import { notifyExperimentAlerts } from "./alerts.ts";

/** Tells the people who look after a game's experiments that one needs them. */
type Notify = (env: Env, projectId: string, text: string) => Promise<void>;

/** Rollouts and stops one run may make, and notices it may give; the rest wait for the next day's run. The review
 *  shares a tick with the other jobs (src/jobs.ts), so a run spends at most 17 D1 queries: 1 list + 1 new installs +
 *  1 read of the reporting currency with its rates + 1 batch of every experiment's results + 1 notices read, then one
 *  rollout (8; a stop is 6, and writing a live config left behind again, done only by a run that acts on nothing, 3),
 *  and one notice (4: the experiment alerts' channels,
 *  the From address, the deliveries' records, the audit entry), sent to at most 3 channels.
 *  ponytail: a second clear answer on the same day waits a day; the paid plan's 1000 queries a tick would lift it. */
const ACTS_PER_RUN = 1;
const NOTICES_PER_RUN = 1;

/** Verdicts no one should act on unseen. */
const ATTENTION: readonly Verdict["state"][] = ["guardrail", "broken_split"];

/** Reviews the game's running experiments with auto set in their plan, as of `now`. A run that acts on nothing writes a
 *  live config a failed KV write left behind D1 again. A winner is rolled out under "rollout" (version-guarded), to
 *  everyone, or to the test's audience as the rule exp:<id> when it had one, and stopped under "stop"; a loser or no
 *  difference is stopped under either, since rolling out the control changes nothing. A guardrail or a broken split is
 *  never acted on: `notify` (by default the channels of the game's experiment alerts) is called once per experiment and
 *  state. One experiment failing leaves the others to run. Returns the number of actions taken: rollouts, stops and
 *  notices. */
export async function reviewExperiments(
	env: Env,
	projectId: string,
	now: number,
	notify: Notify = notifyExperimentAlerts,
): Promise<number> {
	const all = await listExperiments(env.DB, projectId);
	const auto = all.filter((e) => e.status === "running" && e.plan && e.plan.auto !== "off");
	const { actions, acts } = auto.length ? await review(env, projectId, auto, now, notify) : { actions: 0, acts: 0 };
	// A live config a failed KV write left behind D1 (after a rollout or a stop) is put right, by a run that acted on
	// nothing: one that did wrote the live config itself.
	if (!acts)
		try {
			await healLive(env.DB, env.KEYS, projectId, all);
		} catch (error) {
			failed(projectId, null, error);
		}
	return actions;
}

async function review(
	env: Env,
	projectId: string,
	auto: Experiment[],
	now: number,
	notify: Notify,
): Promise<{ actions: number; acts: number }> {
	let judged: { e: Experiment; verdict: Verdict }[] = [];
	try {
		judged = await judgeExperiments(env.DB, projectId, auto, await newInstallsPerDay(env.DB, projectId, now), now);
	} catch (error) {
		failed(projectId, null, error);
	}
	const needy = judged.filter((j) => ATTENTION.includes(j.verdict.state));
	const told = needy.length
		? await noticesSince(env.DB, projectId, Math.min(...needy.map((j) => j.e.started_at ?? 0)))
		: new Set<string>();

	let actions = 0;
	let acts = 0;
	let notices = 0;
	for (const { e, verdict } of judged) {
		try {
			if (ATTENTION.includes(verdict.state)) {
				if (told.has(noticeKey(e.id, verdict.state)) || notices >= NOTICES_PER_RUN) continue;
				notices++;
				const would = e.plan?.auto === "rollout" ? "roll out" : "stop";
				await notify(env, projectId, `Experiment “${e.name}” (${e.id}) won't ${would} on its own: ${verdict.sentence}`);
				await audit(env.DB, "system", "experiment.needs_attention", projectId, e.id, {
					state: verdict.state,
					variant: verdict.variant,
				});
				actions++;
			} else if (verdict.state === "winner" || verdict.state === "loser" || verdict.state === "no_difference") {
				if (acts >= ACTS_PER_RUN) continue;
				acts++;
				if (verdict.state === "winner" && verdict.variant && e.plan?.auto === "rollout") {
					// A test that had an audience keeps its winner to that audience: a rule exp:<id> at 100%.
					const { version } = await getConfig(env.DB, projectId);
					const done = await commitRollout(env.DB, projectId, e.id, verdict.variant, 100, version, e.audience !== null);
					await audit(env.DB, "system", "experiment.rollout", projectId, e.id, {
						variant: verdict.variant,
						percent: 100,
						version: done.config,
						state: verdict.state,
					});
					actions++;
					// If this write fails, D1 and the audit log already have the rollout; the next run's healLive writes it.
					await publishLive(env.DB, env.KEYS, projectId);
				} else {
					// Left out, the audience, traffic and plan keep what is saved.
					await saveExperiment(env.DB, env.KEYS, projectId, {
						id: e.id,
						name: e.name,
						goal: e.goal,
						variants: e.variants,
						status: "stopped",
					});
					await audit(env.DB, "system", "experiment.stop", projectId, e.id, {
						state: verdict.state,
						variant: verdict.variant,
					});
					actions++;
				}
			}
		} catch (error) {
			failed(projectId, e, error);
		}
	}
	return { actions, acts };
}

const noticeKey = (experiment: string, state: string) => `${experiment}\n${state}`;

// The notices already given: the audit log is the record, so no table or column is added for it. Read from the
// earliest start among the experiments asking, through the audit log's (game, ts) index.
async function noticesSince(db: D1Database, projectId: string, since: number): Promise<Set<string>> {
	const { results } = await db
		.prepare(
			"SELECT target, json_extract(detail, '$.state') AS state FROM audit WHERE game = ? AND ts >= ? AND action = 'experiment.needs_attention'",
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
