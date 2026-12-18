---

title: Experiments
description: Plan an A/B test with a metric, a smallest change worth finding and a sample size, read the verdict, and roll the winner out.
section: Live ops
order: 3
---

An **experiment** splits installs into variants that receive different config values, and says which variant did better. The
admin's page for it is called **A/B tests**.

## Plan it

An experiment is a draft until you start it. In a draft you set:

- **Variants**: 2 to 6, each with a name, a weight and the config values it sets. The first is the **control**, and is usually
  empty: it keeps the base config.
- **Audience**: who can be in the test. Platforms, runtimes, versions and countries, or a saved segment. Empty means everyone.
- **Traffic**: the whole percent, 1 to 100, of that audience that is in the test. The rest keep the base config.
- **Goal**: a custom event the test aims to raise, such as `shop:buy`.
- **Plan**: what the test is judged on.

The variants, the goal, the audience, the traffic and the plan's metric and effect can change only while the test is a draft. The plan's `auto` can change at any time. To test something else, stop it and save a new
experiment. A game can run up to {{fact:max_experiments}} at once.

### The plan

A plan has three parts.

- **The primary metric**: the goal event, day-1 retention, day-7 retention, payers, revenue per install, or stages per install.
  Until a test has a plan of its own, it is judged on its goal, or on day-1 retention if it has none.
- **The minimum detectable effect** (MDE): the smallest relative change worth finding. 0.1 is 10%.
- **What the daily review tells you** (`auto`): `off`, `stop` or `rollout`. It never acts on a test itself. See [Automatic actions](/docs/live-ops/automatic-actions/).

From these the page shows the **sample size** each variant needs, and the **days left** at the game's current rate of new
installs.

## Run it

Start the test. Each install is assigned by a stable hash, so it stays in its variant. The SDK picks the same variant and
reports it, and you can read it in the game:

```ts
maywind.variant("level6_difficulty"); // "control" | "easier" | null
```

The variant's values reach the game through remote config, so most tests need no extra code: the game reads `config("level6_wind_speed", 1)`
and gets 0.8 in the `easier` variant.

## Read it

The **verdict** says in a sentence where the test stands and what to do next: wait, stop or roll out. It is one of:

- still collecting
- a winner
- a loser
- no difference
- a guardrail was hurt
- a broken split

In the demo game, "Is level 6 too hard?" has run for 14 days. Its verdict on 2026-12-08 was "Still collecting: each variant
needs about 3,235 installs to show a 10% change in `shop:buy`. About 174 more days." It is honest about it: 235 control installs
and 208 `easier` installs are far from enough.

### How the numbers are made

- Each variant is compared with the control at 0.05. Rates (retention, payers, goal) use a two-proportion z-test. Revenue and
  stages per install use Welch's z-test on the mean.
- A **sample ratio mismatch** check (a chi-square test of the installs each variant got against its weights) flags a broken
  split before any result is trusted.
- Before the planned sample is in, a variant is called a winner or a loser only at p < 0.001, each on its own.
- **Guardrails** are day-1 retention and error-free sessions. The winner named is the best significant variant that hurts
  neither. When every significant variant hurts one, that is reported as a guardrail, not a win.
- A group needs at least 30 installs.
- There is no correction for several variants.
- Error-free sessions are treated as independent although one install's sessions are not, so that guardrail is a little
  overconfident.

## Roll out a winner

From the A/B tests page, send a variant to a percent of players.

- At **100%**, its values join the base values.
- Below that, they become a [rule](/docs/live-ops/rules/) named `exp:<id>` with the test's audience.

The new config version and the experiment's stop are written together, and the publish is version-guarded like any other.

## Limits

- The list judges the running tests and the 20 most recently stopped. Older stopped tests come with `results` and `verdict`
  null. `get_experiment` still judges any one of them.
- Results compare each variant with the first. They need at least 30 installs per group.
- In revenue results, without a [reporting currency](/docs/data/currency/) only the game's main currency is counted.

The [A/B test guide](/guides/first-ab-test/) walks through a test from plan to rollout.
