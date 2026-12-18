---

title: Live ops
description: Change your game without shipping a build. Remote config with rules and rollouts, A/B tests with a verdict, and a daily review that tells you when one is done.
section: Product
order: 2
---

Change a number in the admin and installs get it on their next launch, with no new build. Test two versions, read a
plain verdict, and roll out the winner.

![An A/B test called "Is level 6 too hard?", comparing the normal settings with an easier variant on retention and purchases.](/shots/tests.webp)

## What you get

- **Remote config.** Settings your game reads with a fallback, such as `maywind.config("level6_wind_speed", 1)`. The
  last values are cached, so they work offline.
- **Rules and rollouts.** Up to 20 rules on top of the base values. Each has an audience (platform, runtime, version,
  country or a saved segment), a rollout from 0 to 100 percent, and values. The same installs stay in as the percent
  grows.
- **A/B tests.** Split installs into 2 to 6 variants. Each test has a plan: the metric it is judged on, the smallest
  change worth finding, and the sample size and days left that this needs.
- **A verdict in a sentence.** Still collecting, a winner, a loser, no difference, a guardrail hurt or a broken split,
  and what to do next. A sample ratio check flags a broken split before any result is trusted.
- **Roll out the winner.** Send a variant to a percent of installs from the A/B tests page. The config version and the
  test's stop are written together.
- **A daily review.** Set a test to tell you when it can be stopped, or when it has a winner to roll out. The review never
  stops or rolls out a test itself. A hurt guardrail or a broken split is noted in the audit log for a person to look at.
- **Versioned publishing.** Publishing needs the version you read, so two editors can't overwrite each other.

## How it works

The game downloads its config from `/v1/c` when it starts. An install's variant is picked on the device from its random
id, so Maywind never needs to know who it is. Results come from the same events as every other metric.

Each variant is compared with the first at 0.05, using a two-proportion test for rates and Welch's test for revenue and
stages per install. A group needs at least 30 installs. The method and its known simplifications are written out in the
[README]({{fact:repository}}#experiments).

## Keep reading

- [SDK docs](/docs/sdks/), where `config()` and `variant()` live
- [Game analytics](/product/analytics/) for the numbers a test is judged on
- [AI agent and MCP](/product/ai/): ask for a change, review it as a diff, then apply it
