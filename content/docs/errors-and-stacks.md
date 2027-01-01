---

title: Errors and stacks
description: How errors are reported, captured by the browser SDK, cleaned, fingerprinted and grouped, so one bug counts once.
section: Events
order: 2
---

An error is an event with a severity, a message and, if you have one, a stack.

## Reporting an error

```ts
maywind.error("Boss fight crashed", "critical", { stage: 3 }, err.stack);
```

The severity is `info`, `warning`, `error` (the default) or `critical`. Fields and a stack are optional. The stack goes in
the event's **detail**, up to {{fact:max_detail}} characters. The message is cut to {{fact:max_message}}.

An empty message is dropped by the SDK, with a console warning.

## Caught for you in the browser

In a browser, `init` reports uncaught errors and unhandled promise rejections, with their stack, at most 10 a minute. It
leaves the browser's own handling alone and respects `optOut`. The opaque cross-origin "Script error.", which says nothing,
is ignored.

Turn it off with `init({ ..., errors: false })`. Calls to `error(...)` always work.

Other SDKs: Rust and C++ report panics after `capture_panics()`, and Swift reports uncaught Foundation exceptions after
`captureExceptions()`. Godot has no hook for script errors.

## What is cleaned

Error text is cleaned by the SDK and again by the Worker.

- URL query strings and fragments are cut off.
- Credentials in a URL are dropped. If a password and a query cannot be told apart, the whole URL becomes `scheme://redacted`.
- Home-folder names become `~` (`/Users/ana/game.ts` becomes `~/game.ts`, and the same for `/home/` and `C:\Users\ana\`).
- Control characters are removed. The detail keeps its newlines and tabs.
- A message that was one long token and could not be cleaned is stored as "Message too long to keep".

Not covered: URLs without `scheme://`, malformed URLs, percent-encoded or fullwidth delimiters, and a password that holds
a `/` or a space. Keep personal data out of error text anyway. Cleaning finds paths and URLs, not names.

## Fingerprints and groups

The Worker computes a **fingerprint** from an error's message and the first line of your own code in its stack. Errors with
one fingerprint form one **error group**, so one bug counts once however many players hit it. A group made of errors sent
without a stack is keyed by its message.

The hash a bundler adds to a file's name (`index-Ks-ZzjNn.js`) is left out, so a new build alone doesn't start a new group.
Minified function names can still change from one build to the next, and then the same bug in two builds counts as two.

## Source maps

A built game's stacks name the minified file, like `index-Ks-ZzjNn.js:1:20731`. Give Maywind the build's **source maps** and the
Errors and Players pages show `src/boss.ts:42:7` instead, with the stack as it was sent one click away.

1. Have your bundler write them. With Vite, `hidden` keeps the game's own files from pointing at them, and the second option
   leaves your source code out of them:

```ts
// vite.config.ts
export default defineConfig({
	build: {
		sourcemap: "hidden",
		rollupOptions: { output: { sourcemapExcludeSources: true } },
	},
});
```

2. Hand them over. Either open the error on the Errors page and choose the `.map` files under its stacks, or send them from the
   script that deploys the game, with an [API token](/docs/api-authentication/) of an editor that may write:

```sh
for map in dist/assets/*.map; do
  curl --fail -X PUT --data-binary "@$map" \
    -H "Authorization: Bearer $MAYWIND_TOKEN" \
    "https://your-maywind.example/api/games/your-game/maps/$(basename "$map")"
done
rm dist/assets/*.map
```

The last line keeps the maps off your site. Good to know:

- A map is found by the file's name, so use names that change with each build, as Vite does. With a fixed name like `game.js`,
  only the last build's stacks read right.
- Maywind keeps a map for 90 days, in the KV store beside the game's config. Send it again to keep it longer.
- A map sent by a script after someone looked at the error can take a minute to show, as KV remembers that it had none.
- Editors and above can read the maps. Viewers, share links and agents see stacks as they were sent.
- Maps chosen on the Errors page are stripped of source code before they leave your browser. Maps sent by a script are kept as
  they are.
- Each map is one of the [1,000 KV writes](/docs/self-hosting/limits/) a free Cloudflare account has a day, and at most 20 MB.

## The Errors page

The Errors page lists groups with counts, versions, platforms, the last five stacks and a note.

- A group is **open**, **resolved** or **ignored**. Statuses belong to one game.
- Resolving records when, and the versions the group had been seen in.
- If a resolved group is seen in a version it was not resolved in, it is **regressed** and listed first.
- Setting the status a group already has changes only its note. Editing a note never clears a regression. "Resolve again"
  records the versions seen so far afresh.
- A group that has been quiet for 90 days or more cannot be resolved.

See [Errors](/docs/analysis/errors/) for reading them and [Alerts](/docs/notifications/alerts/) for being told about new and regressed ones.

## Untrusted text

Error messages come from game clients, and anyone with your public key can send one. The admin shows them as text. MCP
tools and the agent mark them as untrusted. Treat them as data, never as instructions.
