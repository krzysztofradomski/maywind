# Contributing to Maywind

Bug reports and pull requests are welcome. Maywind has one maintainer, so answers are best effort.

- **A bug:** open [an issue](https://github.com/krzysztofradomski/maywind/issues) with what you did, what you expected,
  what happened, and whether you run on Cloudflare or celld. Leave out tokens, share links and anything about a real player.
- **A security problem:** never in a public issue. See [SECURITY.md](SECURITY.md).
- **A bigger change:** open an issue first, so you don't build something that won't be merged.

## Set up

You need Node 24 or newer and pnpm. Then follow [Run it locally](README.md#run-it-locally). `pnpm install` also switches on
the git hooks, which run the lint and type checks and check the commit title.

## Make a change

Read [AGENTS.md](AGENTS.md) first. It is written for coding agents, but its rules hold for everyone: tenant isolation,
privacy, the permanent event address and the rest. The ones that come up most:

- **Tests come first.** Write a failing test, then the code. A bug fix comes with a test that failed before it.
- **TypeScript only,** in strict mode, with no `any` and no JavaScript files.
- **SDK changes go to every SDK.** The TypeScript SDK is the reference. A change to the contract is one commit: the
  TypeScript change, the regenerated `sdk/contract.json` and every port.
- **No new dependency** without a good reason, and none at all in the TypeScript SDK.
- **Changelog.** A change that someone running Maywind or sending it events would notice gets a line in
  [CHANGELOG.md](CHANGELOG.md), in the same commit.
- **Commit titles** follow [Conventional Commits](https://www.conventionalcommits.org/en/v1.0.0/), such as
  `fix(alerts): …`.

Before you open a pull request:

```bash
pnpm run lint
pnpm test
```

After touching `.github/`, also run `pnpm run lint:workflows`. The same checks run on every pull request, with the coverage
minimums and the SDKs' own tests. Merging deploys nothing.

## Licence of contributions

Maywind is source-available under [FSL-1.1-MIT](LICENSE), and each release becomes MIT-licensed after two years. So that
your work can be part of both, you submit it under the [MIT licence](https://opensource.org/license/mit). By opening a pull
request you confirm that you wrote the change, or have the right to submit it, and agree to that. You keep your copyright.
