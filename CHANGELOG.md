# Changelog

What changed in Maywind, newest first, a day at a time.

<!-- https://maywind.app/changelog/ is built from this file and isn't deployed with the app: after changing the file, push it
     and run `pnpm run deploy:site`. -->

## 1 January 2027

- Bots no longer count as players of web games. Crawlers and headless browsers opened the game, often failed to draw it, and
  left within a second, which pulled retention down and the share of sessions with an error up. The web SDK, and Godot's web
  export, now send nothing from a browser that says it is run by a program. Your own browser tests are one: pass
  `automated: true` to have them send. Games get this when you build them with the new SDK
- Maywind shows where web players come from. The web SDK, and Godot's web export, keep one word from a player's first visit: the
  link's `utm_source`, else the site that linked to the game, like itch.io, else direct. The Audience dashboard has a table of
  sources with the day 1 retention and revenue of each, and every metric can be split and filtered by source, segments included.
  Installed games have no source, and players you already have show as unknown. Share links as
  `https://your-game.example/?utm_source=newsletter` to tell campaigns apart. Exported installs have a new `source` field
- A segment can pick players by how long they played. "Played for at least 10 seconds" leaves out bots and failed starts, also in
  the data you already have: the Segments page offers it to a game that has no segments yet
- A game left open gets new config. Every SDK now downloads the remote config again when a player comes back after more than 5
  minutes away, not only at launch, and runs the game's `onConfig` functions
- An outage no longer has every open game asking again every 10 seconds. After each failed send the SDKs wait twice as long, up
  to 5 minutes, and go back to 10 seconds once one works. Nothing is lost: events wait in the queue as before
- New SDK versions carry all of this: TypeScript and Swift 2.0.0, Rust and C++ 0.4.0, and Godot 0.2.0, in the GitHub release
  `sdk-v2.0.0`. Setup shows when a game still runs an older one. Coming from the release before, pass your `endpoint` to
  `init`: no SDK has a default any more, and without one it sends nothing
- Errors from a minified game can show the file and line you wrote, like `src/boss.ts:42:7`. Add the build's source maps on the
  Errors page, or send them with one `curl` from the script that deploys the game. They are kept for 90 days, for editors and above
- A new Players page shows what one player did, session by session and step by step. Open it from an error's stack, from the
  players seen last, or with the install id a player sends you. It is for editors and above, and the public demo has it too
- Charts mark the days a config was published and an experiment started or stopped, beside the new versions they already
  marked, and the tooltip says what changed. Labels no longer run into each other
- The admin warns before the database is full, which would stop new events: Settings shows its size, and from 80% of
  Cloudflare's limit (500 MB on Workers Free, 10 GB on Workers Paid) every page says so to who manages the deployment
- Each event writes 7 rows to the database instead of 8, and takes about a tenth less space: an index no query used is gone.
  Workers Free holds the events of 100 players a day for about 2½ years. The pricing page's figures are measured again
- In Godot, a game that waits for its config no longer waits forever when `start` has no `endpoint`
- An error keeps its group when you ship a new web build. Vite, Rollup and esbuild put a hash in each file's name, and a new hash
  used to make the same error a new one: alerts fired again, and a resolved error could not show as regressed. Errors from such
  builds get a new group once, with the first event after you update Maywind

## 30 December 2026

- The Overview no longer asks you to set up the SDK when a game that already has players had none in the chosen period, today
  for example. It says there were no players, or how far they fell against the period before

## 28 December 2026

- A made-up crash report can no longer keep the Worker busy. Anyone with a game's public key could send errors that took about
  0.2 seconds each to group; now they take as long as any other. Existing error groups stay the same
- The limit of 30 sign-in tries a minute per email holds for everyone. A member who may invite others could get past it at
  another member's email. Browsers that members have signed in from before keep their own count
- The agent's conversation in a browser tab is only shown to the member who had it. When a session ended without Sign out in
  that tab, the next member to sign in there could read it. A conversation open now is forgotten once, at the next reload
- On the Tokens page, Revoke is the size of the other buttons. It was stretched across the whole card
- Escape in the agent's panel closes it on deployments without an AI provider too, as it did with one

## 24 December 2026

- A player who opted out causes no requests at all. The SDKs still downloaded the config at each start, with the install id in
  the address; now they use the last one downloaded, and fetch a fresh one when the player opts back in. In the web SDK
  opting out also holds where the browser blocks storage or has no room left, and calling `optOut` before `init` drops what an
  earlier launch had saved
- Opting out in one browser tab also stops the game's other open tabs. One that was sending a long queue used to finish it, and
  one that was idle sent what it still held if the player opted back in
- A damaged event in the saved queue is dropped and the others are sent. Before, it could stop a web game from starting and a
  Godot game from ever sending
- The SDKs need an `endpoint`. Left out, it used to fall back to in.maywind.app, where your game's key is unknown, so events
  were lost. Now the SDK says so once and sends nothing, and `config` gives its fallbacks. The web SDK also no longer
  crashes when `endpoint` is undefined. In C++ and Swift the argument is required
- A game gets the SDK changes above when you build it with the new SDK. Your Maywind serves the new `maywind.js` once you update
  it, and Rust and Swift take the changes from `main` when you update the package. The downloads on GitHub, for Godot and C++
  too, have them from the next SDK release
- The stage funnel lists the stage most players reached first. It followed the order in which stages were first ever played,
  so one early tester could put a late level at the top, and the funnel showed players lost where nobody was
- The Overview says when a game got its first players, where it said nothing had changed, and no longer reports a change in day 1
  retention that a handful of players could cause by chance
- A chart or an Overview asked for again within five minutes is answered from Cloudflare's cache, without reading D1, so the
  Free plan goes further. Numbers of a game with 50 players or more can be up to five minutes old; the Live page's never are
- Each event writes one row less: an index that nothing read is gone. Updating Maywind removes it (migration 0018)
- The MCP server's `list_games` says when each game last sent an event and which batches were refused in the last 7 days, so an
  AI client can tell whether data is still arriving
- The demo's errors are never shown as last seen in the future
- The docs say how to [leave your own play out of the numbers](https://maywind.app/docs/privacy-and-opt-out/#leave-your-own-play-out-of-the-numbers)
- The README is an eighth of its length: how to start, the SDKs and where to read more. How the code is laid out and tested moved
  to [doc/development.md](https://github.com/krzysztofradomski/maywind/blob/main/doc/development.md)

## 20 December 2026

- Copy buttons in the admin work in browsers that refuse the clipboard and over plain http. The button then says "Copied",
  also for a dashboard's share link, and a copy that still fails says so
- New API tokens, invite and reset links, webhook secrets and share links are hidden when made. Copy works without showing
  them, and Show reveals them

## 19 December 2026

- The website has a [showcase](https://maywind.app/showcase/) of games that use Maywind, with a way to submit yours, and the
  [story](https://maywind.app/story/) of why Maywind was made
- Each game in the showcase lists what it is made with, where it plays and how many different events it can send
- The landing page names the SDKs for Godot, Rust, Swift, C and C++ next to the web one, with a link to each
- The website says the same about Unreal and Unity everywhere: Unreal can link the C++ SDK but hasn't been tested, and Unity
  isn't supported
- On small screens the website's top bar stays in place when the menu opens; it jumped up by 17 pixels
- The landing page now opens with "See where players stop. Then fix it.", and its headline shrinks on short windows so the
  buttons stay in view
- The docs have a [security checklist](https://maywind.app/docs/self-hosting/security-checklist/) for running Maywind on your
  own domain, with OWASP's guides for each step
- The website's footer links the certifications page and the sitemap, which now lists every page, the legal drafts included
- The Overview can show today alone, and its date boxes show the period in use instead of staying empty. Today isn't over, so
  it is not compared with the day before
- The Overview says how many of the active players are returning, or that all are new, and that stickiness reads high while a
  game has under 30 days of data
- The finding about errors counts the sessions that hit one; it gave the number of errors as if they were sessions. The
  finding about the stage players drop off at allows for those still playing, and no longer adds the win rate. Reports and the
  agent's game report use the same sentences
- Members can change their own password on the new Password page, by giving the current one. It signs them out on their
  other devices. `POST /api/me/password` does the same
- The 5,000 most common passwords of 12 or more characters are refused when a password is set. Existing passwords keep working
- Strangers who keep trying a member's email can no longer hold up that member's sign-in in a browser they have used before.
  The admin sets a second cookie for this, `__Host-mw_known`
- Signing in, signing out and accepting an invite now refuse requests from another site, as other changes already did
- Pages and text files name UTF-8 in their headers, and maywind.app and its subdomains accept only TLS 1.2 and 1.3
- The security policy gives a deadline for vulnerable dependencies: 7 days for critical and high, 30 for the rest
- A self-assessment against OWASP ASVS 5.0 Level 1 is on the trust page: 51 of 70 requirements met, 6 partly, 0 not met
  and 13 that don't apply, each with the reason
- On maywind.app the header sits at the top of every page, as on the landing page; it was 48 pixels lower on pages outside
  the docs
- The trust page lists two automated scores with their dates: A+ from Mozilla's HTTP Observatory for maywind.app, and 6.3 out
  of 10 from OpenSSF Scorecard for the repository
- SDK releases made from now on are signed: `gh attestation verify <file> --repo krzysztofradomski/maywind` shows that a
  download was built by this repository's release workflow
- maywind.app, demo.maywind.app and status.maywind.app send plain http requests to https

## 18 December 2026

- The admin, reports, alerts and docs say players where they said installs: "Daily active installs" is now "Daily players",
  with "New players" and "Returning players" beside it. The numbers are counted as before, so one person on two devices is
  still two players. Names in the API, exports and the agent tools (`dau`, `new_installs`) are the same. A CSV downloaded from
  a chart has the new titles in its header, and a chart you saved under its old title keeps it
- Raw events pages (`GET /api/games/<game>/events`) and the Data page's download no longer carry `rid`: it counts the
  whole deployment's events, so it told one game's members how busy the others are. `next` is now an opaque cursor
  that only works for the game it came from; `after` takes it or `0`, and a plain number is refused. The daily bucket
  export still carries `rid`
- The daily experiment review no longer stops a test on its own. Under `auto` `stop` or `rollout` it tells you when a
  test has an answer (audited as `experiment.stop_proposed`) and you stop it from the Experiments page, since anyone
  with a game's public key can send the events a verdict rests on
- Sign-in tries are limited per email too, 30 a minute from any number of addresses, on top of 10 a minute per address.
  The new `LOGIN_ACCOUNT_LIMITER` binding is in `wrangler.jsonc`
- A game's event limit is 5000 requests per 10 seconds (was 1000), 250 of them from one sender, and an IPv6 sender is
  now counted by its /56 rather than its /64, so a few senders can't use up a game's limit and get its players refused
- The Audit page shows a member as name and email, and the admin token as "Admin token (deployment)", so a member who
  names themself after the admin token or another member can't pass for them
- An alert whose rule changes between a 5-minute and a daily check goes to the back of its new queue, so changing it
  can't put it ahead of other games' alerts
- The website and docs were checked against the code and corrected: the web SDK is about 7 KB compressed (the pages said 4
  and 6), it reads the browser's user agent on the device to find the OS (and never sends it in an event), segment
  audiences hold installs that played in the last 30 days, revoked API tokens are kept, and the agent runs on celld with a
  provider you name
- The pricing page has new examples, from a game jam entry to a breakout hit, in place of games with 100,000 people playing
  a day. The costs were measured again, and the page now says how long events fit in one database
- The comparison pages price games with 100, 2,000 and 10,000 people playing a day, and show Maywind's estimated cost beside
  the other product's. The other products' prices were read again on 18 December

## 12 December 2026

- A game's dashboards can be put in order and hidden, built-in ones included, on the new Arrange page in the sidebar.
  `PUT /api/games/<game>/dashboards` takes `order` and `hidden`, and the `GET` answers with them. Upgrading applies
  migration 0017
- The docs say [what counts as an install](https://maywind.app/docs/analysis/retention/#what-counts-as-an-install), in a
  browser and in an app, and why retention in browsers reads low. The New installs chart says it too
- The session cookie is now `__Host-mw_session`: always Secure, including behind celld's TLS proxy, and only ever set by
  the admin's own host. Everyone signs in again once. A localhost dev server keeps plain `mw_session`
- Every reply carries HSTS (a year) and nosniff. Admin API and MCP replies are never cached and never readable by
  another origin; `openapi.json` is cached only by the browser that asked. The landing page cannot be framed
- serde_json 1.0.157 in the Rust and C/C++ SDKs (RustSec advisories, none reachable from the SDK), and ws 8.23 in
  the dev tools
- The celld end-to-end test builds again: it copies `package.json`, which the API description reads its version from
- Commit titles follow [Conventional Commits](https://www.conventionalcommits.org/en/v1.0.0/), checked by a commit-msg
  hook

## 11 December 2026

- The agent can run on an OpenAI-compatible provider instead of Workers AI: set `AI_BASE_URL`, `AI_API_KEY` and
  `AI_MODEL`. On celld, which has no Workers AI, the agent works this way
- A game can get a new key on its Setup page. The old key works beside it until you turn it off, so builds already out
  keep reporting
- Every SDK takes the game's earlier keys (`previousKeys`, `previous_keys`, `add_previous_key`), so players keep their
  install id, opt-out and unsent events when a build has a new key
- The Setup page's Health card says when a game's Rust, Swift, Godot or C++ SDK is out of date, not just the web SDK.
  In `GET /api/games/<game>/health`, `latest_sdks` replaces `latest_ts_sdk`
- Each `sdk-v*` release on GitHub carries every SDK: `maywind.js` and `maywind.d.ts`, the Godot addon as
  `maywind-godot.zip` and the C/C++ archives, now named `maywind-cpp-<platform>.tar.gz`. The website's downloads point there
- The Godot SDK drops every trailing slash of an endpoint, not just one, as the other SDKs do

## 9 December 2026

- Members can sign in through Cloudflare Access instead of a password. Access makes no one an owner: the first owner
  is still added with the admin token
- Writes are refused when they come from another site
- Signing out ends the session on the server, on every device, and forgets the agent's conversation in that tab
- One address can't use up a game's event limit: each key and address gets 250 requests per 10 seconds before the
  game's shared limit
- The web SDK keeps each game's saved events and config under its own key, so two games on one site no longer mix
  them. Events saved offline under the old names aren't sent
- Auto rollout tells the experiment alerts' channels a winner is ready instead of publishing it. Losers and
  no-difference tests are still stopped
- Experiment notices go only to alerts whose maker could still set them up
- An alert keeps its place in the check queue when its rule changes, so one game's alerts can't hold up another's
- One game's export backlog no longer holds up the games after it
- A game holds at most 10 reports, and the portfolio 10
- The API reference says which routes refuse API tokens and which need access to every game
- The Swift SDK no longer reads a whole long error message to tell it from a blank one, which took seconds on Linux
- The Swift SDK drops an endpoint's trailing slash, as the web SDK does: on macOS 15, `https://x/` sent events to
  `//v1/e`
- The website: product, solutions, docs, guides, comparisons, pricing, FAQ, trust centre, legal drafts and this
  changelog

## 8 December 2026

- Docs generated from the code: the metrics, the REST API, the event format and the SDKs, with search, `llms.txt`
  and a Markdown copy of every page
- Site builder: Markdown pages, shared layout, navigation, link checker
- Site facts; licence FSL-1.1-MIT
- The agent's bare page addresses become links, and a lost answer stops waiting after 2 minutes
- Agent eval rerun after the fix wave: the default scores 9 of 10 again
- The audit rule names the agent's chat as a POST that changes nothing
- Docs: the reservation in 0015's comment, the model table by neurons, and the agent's page after the fixes
- A proposal made on a config that has changed since says so, and Apply is off
- A give-back that fails is logged, and the chat's own error is still the answer
- Local dev without Workers AI says to start it with pnpm run dev -- --ai
- The agent reads a reply's text in parts and its tokens by either name, and tells the model when its arguments aren't JSON
- The agent's prompt says its earlier answers may quote game text too
- A rule in a proposal's diff is labelled by its name and id
- An answer links only to this game's pages; any other link is text
- Eval: tool numbers come from values and text, not the digits of dates or keys; units are checked; a proposal grounds only what the model didn't set
- A chat that fails partway keeps the tokens it spent, given back with its message in one batch
- A member's API tokens spend the member's daily agent messages
- The agent takes up to 200 turns and the admin sends only the last 8
- A tool result fits the model's 6,000 characters as whole JSON: strings clipped, the summary first, long lists halved with a note
- A proposal that reorders the rules shows the new order as its own row
- Document the agent
- A proposal's diff compares own keys only and shows every value whole
- Admin: chat with the agent; Ask about this on findings and charts
- Settings: AI budget and model
- Agent eval; default model chosen by it
- The agent's daily budget is reserved before the model runs, so parallel chats can't pass it
- The agent: answers from the metric engine, proposes changes, never makes them
- pnpm run dev needs no Cloudflare login; --ai connects Workers AI
- Workers AI binding, optional and detected
- Move MCP tools into a module the agent can share
- The experiments list judges its tests in one batch, with one read of the conversion
- The Settings Data card points to each game's Setup page for how long events are kept
- A day whose export failed is finished by the next day's run, up to 7 days back
- An experiment's revenue converts with a reporting currency, and counts the main one without
- plans test: find the rates statement in its new shape
- The export's last-run record counts every game's files and names the failed game
- doc/data.md: an install's version is the one first seen; gzip in the BigQuery external table
- MCP get\_metric says which currency money is in, and whether it was converted
- A period before the first stored rate converts at the earliest one
- The ECB's rates are given up on after 10 seconds
- An export prefix refuses ".", ".." and empty parts
- An S3 error code that names an object's own property gets no fix
- The admin's download asks for 2,000 events a request
- A download's paging ends at its range's last event, not the game's
- Document exports, retention and warehouse recipes
- Revenue in one reporting currency, from the ECB's daily rates
- Retention period per game; erase one install on request; installId() in every SDK
- Daily export to your own R2, S3 or GCS bucket
- Raw events API and download as CSV or NDJSON
- The share-limit test bursts in parallel with a made-up token, and the status batch test seeds a beat an hour, so neither depends on the machine's speed
- Share links allow 300 requests a minute per address, so viewers behind one office address aren't cut off
- Share-link requests are limited to 60 a minute per address
- The status probe writes the key store at most once an hour
- A game has at most 5 alerts checked every 5 minutes
- Hot paths gain the job runner, notify and status; celld's scheduler calls on the 5-minute boundary
- Webhooks: ports 443 and 8443 only, a signed timestamp, targets up to 2000 characters
- An alert that got better while muted says Back to normal after the mute
- Alerts check their maker when they run, as reports do
- Alerts and reports claim before they send: a failed record never sends twice
- A daily alert reminds at its first check of each new daily period
- Status and alerts-fast start first on every tick; the rotation covers the other jobs
- Status page reads one row per component and day, kept a minute at the edge; no per-tick statement scans a growing table
- Document alerts, reports, email and the status page
- Daily housekeeping keeps deployment tables small
- Intake looks up only game keys (pk\_), never a live config or the status probe kept in the same namespace
- Status page: a heartbeat every 5 minutes, 90 days of uptime, incident notes
- Scheduled reports by email, Slack, Discord or webhook
- Alerts: thresholds, changes, anomalies, quiet games, new and regressed errors, experiment verdicts
- Tests use template literals, so lint reports nothing
- celld: block the nodes' outbound traffic to private ranges, since a webhook's name can resolve to one
- Channels and Settings: email when Email Service is there, Slack, Discord and signed webhooks always
- Job runner: one cron trigger, or POST /api/jobs/run where there is no cron
- The stack test counts eight MCP tools, get\_experiment included
- Hot paths: src/resolve.ts, which decides what every GET /v1/c serves
- A running test counts day 1 and day 7 only once the install's day is over
- The experiments list judges running tests and the 20 most recently stopped
- Rollouts write KV once after one D1 batch, the review heals a stale live config, and an auto rollout keeps the test's audience
- An experiment's goal and variants are fixed once it starts
- Verdict: guardrails checked on the winner named; early calls only on a variant's own p \< 0.001; averages shown as numbers
- MCP: get\_experiment; config rules over MCP; docs
- The config preview names a rule that has no name yet
- Admin: config rules with preview; experiments with a plan and a verdict
- Experiments can stop or roll out on their own when the answer is clear
- Roll out an experiment's winner to everyone or a share of players
- Experiments explain themselves: sample size, days left, verdict and next step
- Experiments for an audience and a share of traffic
- Config still answers with the base values when segment membership can't be read
- Target config and experiments at saved segments, refreshed daily
- Config rules: values for an audience or a percentage of installs, resolved per request
- Carried fixes: first\_version from all versions, stage suggestions, and tests for C1, C9, C11, C16
- The upgrade test reads what phase 3 added over an old database
- README says distribution, describes the Portfolio's Daily active, and states the licence as chosen
- Share and template edges: expired links unlisted, one-statement create, 404 on a missing template
- AGENTS.md names every module that reads admin tables, and templates as deployment-wide
- errors.ts gets its own unit test file; the README lists the phase's new modules
- Hourly charts stop at the current hour today
- A saved widget's dim, title and event are checked; its dim's label is read safely
- Field names are read from a partial index of the events that carry fields
- Listing templates needs analyse; an owner's write token may edit them
- Segment rules look back 365 days at most and group by +install\_id
- An impossible calendar day answers 400 instead of a 500 or another day
- The Portfolio asks each game's row on its own, within D1's 50 queries per request
- The field picker test uses a game without fields, now that the demo game sends them
- Document segments, funnels, Explore and errors
- The demo shows errors, a funnel, a segment and the portfolio
- Dashboard panels stay open when clicked before the page has settled
- Portfolio: every game's headline numbers on one screen

## 4 December 2026

- Dashboard templates for every game, and read-only share links
- Share links: created only when signed in, and only while their creator still has access
- Boot time and memory on the Performance dashboard
- Errors: regressions found from every version and past every filter
- Errors page: grouped errors with stacks, versions and a status that notices regressions
- Explore: links can't break the page; deleted funnels say so
- Explore: ask any metric any question, then keep it on a dashboard
- Field breakdowns rank by the metric's own total; Field picker tested
- Field breakdowns pick their 7 largest values in SQL
- Break any event metric down by one of its fields
- Feature matrix: how widely and how often each custom event is used
- Distributions: whole-number bins for counts, and the game's currency in tables
- Distributions: how session length, spend and attempts spread across installs
- Hourly table rows: template literal
- Hourly charts for ranges up to 14 days
- Economy table keeps each in-game currency apart (GROUP BY position, not ev's own currency column)
- Retention cohorts group by day offset, not the events' sequence number n
- Retention from any start event to any return event
- Funnels: later steps bounded to the period, first-occurrence windows stated
- Funnels: the median's row cap counts every group
- Custom funnels from any sequence of events, with a time window
- Fingerprint speed test takes the best of three rounds, so a busy suite can't fail it
- Segments: compare mode only on single-line charts, and tests that see the chart
- Saved segments, behavioural cohorts and segment comparison
- A read-only API token can't revoke tokens
- Segments: within D1's parameter limit, computed once per query, typed field comparisons
- Segments: a compiled install filter every metric respects
- README: non-ASCII scheme letters are outside URL redaction too
- URLs joined or nested without whitespace are redacted one by one in every SDK; the README lists what URL redaction does not cover
- One deterministic URL rule in every SDK: ambiguous credentials or queries become scheme://redacted, so no shape keeps a secret
- Path-less URLs can't smuggle a token past redaction; URLs run to whitespace; the Godot runner fails on script and parse errors
- URL credentials are removed before the query in every SDK; Swift redaction is fast again; small parity and privacy fixes
- Phase 2 review fixes: batches stay under the browser keepalive limit and beacons never lose events; bounded saved queue; redaction of spaced home folders and URL credentials; legacy cap back to 64 KiB; a real upgrade test
- Document event fields, error capture, sequence numbers and integration health
- Charts stay visible, dimmed, while a filter change loads; only a game change clears them
- Worker-only refusal constants leave the wire file, so the SDK stops shipping them
- Health writes are bounded and indexed, samples are cleaned, every refusal has a fix; the sign-in limiter test waits out minute boundaries
- Setup shows integration health: what arrived, what was refused and why, the last events
- Fix the flaky admin tests at their causes, including a blank-page race on the public demo; tighten key-in-URL tests and docs
- Config requests say who is asking; event posts carry the key so the Worker limits before reading the body
- Godot samples memory only where it's real; gates and boot resets are tested; Rust reads memory outside its lock; Options::new
- playable() measures boot time; native SDKs report memory
- Batches say which SDK and version sent them
- Event numbers count within a session, so two windows or processes never collide and nothing is written per event
- Each event carries the install's counter, so a retried batch is stored once
- Swift cuts URL queries by scalar; a message too long to clean keeps its event
- Trait impls and stripped frames fingerprint correctly; redaction drops split tokens and runs in linear time in every SDK
- Real Rust backtraces trim and fingerprint correctly; redaction is bounded and agrees across SDKs; Swift captures nothing after opt-out
- Fingerprints group the same bug across builds and players; stacks lose URL secrets and home folders; the fingerprint scan is bounded
- Errors carry their stack and a fingerprint; the web SDK reports uncaught errors itself; native SDKs can capture panics and exceptions
- Every SDK cleans field text like the reference before cutting, Swift cuts by scalars, and empty fields are left out everywhere
- Swift README: the SDK cuts field text before queueing
- Field text is cut to 100 characters in every SDK and the body cap fits any valid batch; the SDK copies fields when queueing
- Event fields: up to 16 named values on any event, in every SDK
- Phase 1 review fixes: only members mint tokens; owners have every game; upgrade tests; audit names what was created; stored hash cost and NFC
- Docs: the demo also serves the OpenAPI document; name the token guard; say exactly what tokens can do
- Document accounts, tokens, the audit log and the REST API
- Audit shows names; the admin only offers what your role can do; one /me per load; invite page leaves no history
- Admin: sign in by email, Team, Tokens and Audit pages; navigation follows your role

## 3 December 2026

- OpenAPI: the server is the origin, so paths resolve once; public routes list the errors they can give
- OpenAPI document generated from the route table
- Audit details stay under 2 KB whatever is sent; reading the response can't fail a write; replays aren't logged
- Audit log: who changed what, from the admin, the API and MCP
- Members are managed while signed in, never by API tokens; a link needs its issuer to still manage the team
- Links expire when access changes or their issuer no longer covers the member; tokens can't issue reset links
- Every change to a member's role or games is checked against the caller's access; scoped admins see only members they contain
- Members can only give or change access they have; tokens follow their owner's current access; links supersede each other
- Team and token routes: invites, reset links, scoped API tokens
- Origin checks compare hosts again; celld dev migrations need the admin token; public routes get their own context; a stricter permission matrix
- Only members who see every game can add games; the demo needs access to it; set\_up\_game never reveals a hidden game
- One route table: each route names the action it needs; every role tested on every route
- Admin tokens starting with mw\_ still work; disabled users' tokens stop; only the admin token has full access until roles are checked
- Sign in with an email and password; API tokens; sessions end when a user changes
- The read guard refuses the deployment-wide account tables too
- Accounts: users, invites, API tokens and audit tables; password hashing; role matrix
- Plan: go past GameAnalytics, phase by phase
- Fix the flaky demo recording test: time live players from one moment
- Rate limiter: drop the oldest count when full; count IPv6 callers by /64
- Document each SDK in a README beside it
- Test every SDK on pull requests, Apple platforms included
- Add Rust, Swift, Godot and C++ SDKs, held to the TS SDK's contract
- Bound the celld rate limiter: count only real game keys, cap each limit
- Run on celld: self-hosted Workers on your own machines
- Feed the public demo from canned data; it no longer reads the database
- Add a public demo: anyone can look at the demo game, read only
- Swap the overview hero's ribbons for streaks like the landing page's
- Fly ribbons in the overview hero; land section links on their headings; widen the tuning section
- Let a deployment make its demo game read only; fix the test event button
- Add the hosted environment that app.maywind.app is deployed from
- Check tests and scripts in strict mode, with no `any`
- Make everything TypeScript: tests, scripts and the pages' scripts
- Split unit and e2e tests, enforce hot-path coverage, widen the checks
- Build the admin app and the landing script with Vite
- Add Biome, oxlint and knip; format the code and fix what they found
- Test every surface, move to pnpm, add a pipeline and performance metrics
- Close the gaps a full review found; test the SDK
- Fix what the Codex review found
- Fix what the adversarial review found in the refactors
- Add a glossary; document the game store, metric engine and wire format
- One description of the wire format, shared by the SDK and the Worker
- Scoped queries take values by name
- Overview headlines come from the metric runners
- Project store owns appending events and erasing a game
- MCP tools read from the metric engine; remove report.ts
- Trim the landing page, limit sign-in tries, expire sessions
- Add the studio: admin app, 47 metrics, remote config and A/B tests
- Turn Maywind into self-hostable game analytics
