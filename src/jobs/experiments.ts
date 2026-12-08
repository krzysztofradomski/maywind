// The daily experiment review: a running experiment whose plan says auto "stop" or "rollout" acts on its own once the
// verdict is clear, so a finished test doesn't keep half the players on the worse variant until someone looks. It never
// acts when the answer can't be trusted as it stands (a guardrail hurt, a broken split): it asks for a person instead,
// once per experiment and state. Every action is audited with the actor "system".
// ponytail: called from tests only until phase 5's job runner registers it (daily).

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
import { judgeExperiment, newInstallsPerDay } from "../metrics.ts";

/** Tells the people who look after a game's experiments that one needs them. */
type Notify = (env: Env, projectId: string, text: string) => Promise<void>;

// ponytail: there is no channel yet; phase 5 Task 2 passes the game's experiment channel. Until then the audit entry
// experiment.needs_attention, which the job writes for every notice, is the notice.
const auditOnly: Notify = async () => {};

/** Rollouts and stops one run may make; the rest wait for the next day's run. A rollout costs about 9 statements and a
 *  game runs at most MAX_EXPERIMENTS (10) experiments, so two keep a run within D1's 50 statements per invocation:
 *  1 list + 1 live config check + 1 new installs + 10 results + 1 notices read + 2 × 9 + 8 notices = 40 at worst (the
 *  test measures it), and 2 more when the live config is written again.
 *  ponytail: a third clear answer on the same day waits a day; a cheaper rollout or the paid plan's 1000 lifts it. */
const ACTS_PER_RUN = 2;

/** Verdicts no one should act on unseen. */
const ATTENTION: readonly Verdict["state"][] = ["guardrail", "broken_split"];

/** Reviews the game's running experiments with auto set in their plan, as of `now`. First, a live config left behind D1
 *  by a failed KV write is written again. A winner is rolled out under "rollout" (version-guarded), to everyone, or to
 *  the test's audience as the rule exp:<id> when it had one, and stopped under "stop"; a loser or no difference is
 *  stopped under either, since rolling out the control changes nothing. A guardrail or a broken split is never acted
 *  on: `notify` is called once per experiment and state. One experiment failing leaves the others to run. Returns the
 *  number of actions taken: rollouts, stops and notices. */
export async function reviewExperiments(
	env: Env,
	projectId: string,
	now: number,
	notify: Notify = auditOnly,
): Promise<number> {
	const all = await listExperiments(env.DB, projectId);
	// A live config a failed KV write left behind D1 (after a rollout or a stop) is put right first.
	try {
		await healLive(env.DB, env.KEYS, projectId, all);
	} catch (error) {
		failed(projectId, null, error);
	}
	const auto = all.filter((e) => e.status === "running" && e.plan && e.plan.auto !== "off");
	if (!auto.length) return 0;
	const perDay = await newInstallsPerDay(env.DB, projectId, now);
	const judged: { e: Experiment; verdict: Verdict }[] = [];
	for (const e of auto) {
		try {
			judged.push({ e, verdict: (await judgeExperiment(env.DB, projectId, e, perDay, now)).verdict });
		} catch (error) {
			failed(projectId, e, error);
		}
	}
	const needy = judged.filter((j) => ATTENTION.includes(j.verdict.state));
	const told = needy.length
		? await noticesSince(env.DB, projectId, Math.min(...needy.map((j) => j.e.started_at ?? 0)))
		: new Set<string>();

	let actions = 0;
	let acts = 0;
	for (const { e, verdict } of judged) {
		try {
			if (ATTENTION.includes(verdict.state)) {
				if (told.has(noticeKey(e.id, verdict.state))) continue;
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
	return actions;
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
