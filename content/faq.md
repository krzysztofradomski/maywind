---

title: Frequently asked questions
description: Answers about what Maywind is, how it is priced and hosted, what it measures, how the AI agent works, and what it stores about players.
section: Resources
order: 4
faq: true
---

Can't find your question? Ask in [GitHub Discussions]({{fact:contact_questions}}) or see [support](/support/).

## About

### What is Maywind?

Maywind is game analytics, remote config and A/B tests in one Cloudflare Worker that you run in your own account. It
tells you how many players play, whether they come back, where they stop and what breaks.

### Who is it for?

Indie developers and small studios that make games for the web, itch.io, iOS and Android (with Capacitor), desktop
(Electron, Tauri or Steam) and native engines such as Godot, Bevy and custom C++ engines.

### Can I read and change the code?

Yes. It is source-available under the Functional Source License (FSL-1.1-MIT), not an OSI-approved licence. You can read the code, change it and
self-host it, including for a commercial game. You can't offer it as a competing product or hosted service. Each
release becomes MIT-licensed two years after it is published.

### Who makes Maywind?

{{fact:maintainer}} makes and maintains Maywind. The legal entity behind it is: {{fact:legal_entity}}.

### Is there a hosted version?

Not yet. Plans: {{fact:hosted_plans}}. Today you run Maywind yourself.

### How is it different from the others?

It runs in your account, stores no personal data and charges nothing for features. See the [comparison pages](/compare/)
for the details, with sources.

## Getting started

### How do I start?

Follow the [quickstart](/docs/quickstart/). You deploy Maywind with one click, add a game, add the SDK and see the first
event in about ten minutes. Or open the [live demo](https://demo.maywind.app) first.

### What do I need?

A Cloudflare account and a GitHub account for the one-click deploy. A game that can run one of the
[SDKs](/docs/sdks/).

### Is there a demo?

Yes. The [live demo](https://demo.maywind.app) shows a made-up game with made-up players. You can also load the same
demo game ("Paper Kites") into your own deployment.

### How do I know it works?

Each game has a Health card on its Setup page. It shows what has arrived, which events were turned away and why, and
which SDK versions are sending.

### Which events should I send?

Start with stages (`progress`), purchases and a few custom events. See [plan your events](/docs/plan-events/).

### Can my team use it?

Yes. Invite members from the Team page. There are four roles (viewer, editor, admin and owner), and access can be limited
to chosen games. See [members and roles](/docs/members/).

## Pricing and hosting

### What does Maywind cost?

The software is free and has every feature. You pay Cloudflare for what your deployment uses. For most
indie games that is $0 or $5 a month. [Pricing](/pricing/) has examples from a game jam entry to a breakout hit.

### Can I run it on Cloudflare's free plan?

For a small game, yes: up to about 130 people playing a day, if you open the Overview and two dashboards once a day. Past
that, Workers Paid is $5 a month for your whole Cloudflare account. [Pricing](/pricing/#what-cloudflare-charges) has the
examples and how the numbers were measured.

### Is there a startup discount?

No. Self-hosting is free for every studio.

### What will hosted Maywind cost?

{{fact:hosted_price}}.

### Can I resell it?

No. The licence forbids offering Maywind as a competing product or hosted service.

## Analysis

### What does Maywind measure?

{{fact:metric_count}} metrics in {{fact:metric_groups}} groups: engagement, retention, progression, monetization, economy, custom events, quality,
performance and audience. The [metrics reference](/docs/metrics/) lists each one with its definition.

### Does it count players?

It counts installs and calls them players. An install is one copy of a game on one device, known only by a random id.
One person on two devices counts as two players. In a browser, an install is one browser at one web address. See
[what counts as an install](/docs/analysis/retention/#what-counts-as-an-install).

### How is retention counted?

Strictly: a player counts for day N only if they played exactly N days after their first day. Days are UTC.

### Can I build my own dashboards and funnels?

Yes. Build dashboards from the metrics, save segments, and make funnels of 2 to 10 steps with a time window. The Explore
page asks any metric any question.

### Can I see what changed without opening every chart?

Yes. The Overview says in plain words what changed against the period before and links each finding to its chart.

### Does it track errors?

Yes. Errors are grouped by fingerprint, so one bug counts once. A group that comes back in a newer version is marked as
regressed. The SDK reports uncaught browser errors by itself. Add your build's source maps and a minified stack shows
[the file and line you wrote](/docs/errors-and-stacks/).

### Can I share a dashboard with a publisher?

Yes. An editor can make a read-only share link for a custom dashboard. It can expire and can be revoked.

## Live ops

### How does remote config work?

You change a value in the admin and players get it on their next launch, or when they come back to an open game after more
than 5 minutes. The game reads values with a fallback, for example `maywind.config("level6_wind_speed", 1)`.

### Can I target part of my players?

Yes. Rules apply values to an audience (platform, runtime, version, country or a saved segment) and to a percent of it.
A config can have up to 20 rules.

### How do A/B tests work?

Maywind splits players into 2 to 6 variants by weight and judges them on a metric you pick. The page says in a sentence
whether the test has a winner, a loser, no difference or a problem, and what to do next.

### Can a test act on its own?

No. A daily review can tell you when a test has a clear answer, and you stop it or roll out the winner. A verdict rests on
events that anyone with the game's public key can send, so a person always decides.

### Can two people overwrite each other's config?

No. Publishing needs the version you read, so a second editor's change is refused until they read the new version.

## AI

### What can the agent do?

Answer questions about a game, such as where players quit, what changed this week and whether a test is done. It shows
the steps it took and links to the pages with the numbers.

### Can it change my game?

It proposes changes as a diff. A person with the right role presses Apply. It never publishes by itself.

### What does it run on?

Your own Cloudflare Workers AI, with `@cf/google/gemma-4-26b-a4b-it` as the default model, or an OpenAI-compatible
provider you name. On celld, which has no Workers AI, it needs such a provider. It isn't available on the public demo or
on share links.

### How much does it cost?

Workers AI gives 10,000 neurons a day free. With the default model an answer used about 128 neurons in the eval, so the
free allocation covers about 78 answers a day. Beyond that Workers Paid charges $0.011 per 1,000 neurons.

### Can I use Claude, ChatGPT or Cursor?

Claude and Cursor, yes: through the MCP server at `/mcp`, with an API token. Any MCP client that speaks Streamable HTTP
and lets you set a request header can connect. ChatGPT can't connect directly today: it offers OAuth or no
authentication, and Maywind's MCP server takes a bearer token. See [the MCP setup](/docs/ai/mcp/#chatgpt).

## Platforms and SDKs

### Which platforms does it support?

Web and itch.io, Capacitor (iOS and Android), Electron, Tauri, Rust, Swift, Godot and C and C++. See the
[solutions](/solutions/) pages.

### Is there a Unity or Unreal SDK?

There is no plugin for either.

- **Unreal** can link the [C++ SDK](/docs/sdks/cpp/), which is a static library with a C++17 header. It hasn't been
  tested in Unreal yet. If you try it, [say how it went](/contact/).
- **Unity** isn't supported. It would need a C# wrapper and a dynamic library, and Maywind has neither.

### How big is the SDK?

The TypeScript SDK is one file with no dependencies, about 8 KB compressed.

### Does it work offline?

Yes. Every SDK keeps events on the device and retries them, and caches the last remote config.

### Do the SDKs behave the same?

Yes. The TypeScript SDK is the reference and the others are ports checked against one contract file by their tests.

### Can players opt out?

Yes. `optOut(true)` stops sending and deletes queued events, and the choice is remembered.

## Data, privacy and security

### What does Maywind store about players?

A random install id, the OS and runtime, the game version, the events your game sends, a two-letter country code and, for
web games, the site a player first came from. It stores no IP addresses and no user agents. Cloudflare's invocation logs and traces are off in the default setup.

### Is an install id personal data?

It isn't tied to a device or a person, but whether it counts as personal data depends on your law and what else you
hold. Read [the GDPR page](/trust/gdpr/) and ask a lawyer.

### Does maywind.app use cookies or analytics?

No. The website sets no cookies, loads no third-party scripts and runs no analytics. A deployed admin sets two essential
cookies when a member signs in.

### Can I delete a player's data?

Yes. Ask the player for their install id, which your game can show with `installId()`, and use Erase an install on the
game's Setup page.

### How long is data kept?

For as long as you choose: 7 to 3,650 days per game, or forever. A daily job deletes older events.

### Can I get my data out?

Yes, through the REST API, CSV and NDJSON downloads and a daily export to your own bucket.

### Is Maywind secure?

See the [security page](/security/). It lists what is stored, how access works and which checks run on the code. Maywind
holds no security certification.

### Is there a bug bounty?

{{fact:bug_bounty}}. Report a vulnerability privately; see [responsible disclosure](/trust/responsible-disclosure/).

## Self-hosting

### How do I deploy it?

Use the Deploy to Cloudflare button, or deploy by hand with Wrangler. See [self-hosting](/docs/self-hosting/).

### How do I upgrade?

Deploy the new version with `pnpm run deploy`, which also applies the database migrations. Upgrade the Worker before you
ship a game built with a newer SDK.

### Can I use my own domain?

Yes. Uncomment `routes` in `wrangler.jsonc` and name your hostnames. Games ship the event address, so choose it once.

### Can I run it without Cloudflare?

On your own machines, with celld, which runs Cloudflare Workers applications with the data in your own bucket. Workers AI
and Email Service aren't available there: the agent runs on an OpenAI-compatible provider you name instead.

### Is there a status page?

Yes, each deployment can publish one for its own parts. See [the status page docs](/docs/self-hosting/#status-page).

### Do I need a cron job?

On Cloudflare, no: a cron trigger runs the background jobs every 5 minutes. On a host without cron, call the job runner
every 5 minutes.
