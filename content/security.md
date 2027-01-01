---

title: Security
description: How Maywind is built to keep game data safe. What is stored and what never is, how access works, the checks on the code, and how to report a problem.
section: Support
order: 3
---

This page says what Maywind does about security, and what it doesn't. It is a statement, not an audit, and Maywind holds
no security certification. See [certifications](/trust/certifications/).

## Architecture

Maywind is one Cloudflare Worker with a D1 database and a KV store. When you self-host, it runs in your Cloudflare
account, and your game's data stays there. One deployment serves every game you make.

- Every row of game data carries a game id, and one module is the only way event data is read or written, so one game's
  queries can't reach another game's rows. Admin tables are filtered by game id wherever they are read.
- The public demo reads no database. It shows canned data from static files and refuses every other request.
- There is no server of ours in the path. A self-hosted deployment sends nothing about your games to Maywind.

## What is stored, and what never is

Maywind stores no IP addresses, no user agents and nothing else that identifies a device or a person. Country is the
two-letter code Cloudflare gives each request. For web games it keeps the host of the site a player first came from, not
the page. Each install is a random id. Cloudflare's invocation logs and traces are
off in the default configuration, because they record request metadata.

It does store what your game sends: event types and names, numbers, fields you choose, the OS and runtime, the game
version, and error messages and stacks. Error text is cleaned before storing, by the SDK and again by the Worker:
URL query strings, fragments and credentials are cut, home-folder names become `~` and control characters are removed.
That finds paths and URLs, not names, so keep personal data out of field values and error text.

Text from games is untrusted. The admin shows it as text, and no page has an inline script. The admin's headers allow
scripts only from the deployment itself.

## Encryption

Data moves over TLS. Cloudflare encrypts D1 at rest and protects traffic between Workers and D1 with TLS, as described in
[D1's data security page](https://developers.cloudflare.com/d1/reference/data-security/). Maywind adds no encryption of
its own on top of that.

## Authentication, roles and the audit log

- **Sign-in.** Members sign in with a password of at least 12 characters, kept as a PBKDF2 hash with a salt. The 5,000 most
  common ones are refused. Members change their own on the Password page, which ends their other sessions. The session
  is one cookie (`__Host-mw_session`: Secure, HttpOnly, SameSite=Strict, 30 days, locked to the admin's host; plain
  `mw_session` on a localhost dev server). Sign-in tries are limited to 10 a minute per address and
  30 per email. Strangers who keep trying one email can hold up that member's
  sign-in, but not in a browser the member has signed in from before: a second cookie, `__Host-mw_known`, gives it its
  own count. The admin token still works too.
- **Requests from other sites.** A change sent from another address is refused, signing in and out included.
- **Headers.** Every reply carries HSTS and nosniff. The admin and the landing page cannot be framed by another site,
  and the admin API and MCP replies are never cached and never readable by another origin.
- **Roles.** Viewer, editor, admin and owner, each with access to all games or a list. A member can only give access they
  have, and can't change their own role.
- **API tokens.** Shown once and stored only as a SHA-256 hash. A token never has more access than its member, can't
  manage members and can expire.
- **Share links.** A read-only link to one dashboard. Its token is stored as a hash, can expire and can be revoked.
- **Audit log.** Every successful change through the admin API or MCP is recorded with who, what, when and which game. It
  never records passwords, tokens or their hashes. Entries older than 400 days are deleted.
- **The AI agent** proposes changes and never publishes them. A person applies them with their own role.

## Dependencies and builds

Packages are installed with pnpm under these rules: a release isn't used until it is a day old, a version with weaker
publisher verification than an earlier one is refused, dependencies of dependencies must come from the registry, and
only two packages may run install scripts. The SDK has no dependencies. A test fails if a JavaScript file is checked in.

A known vulnerability in a dependency is fixed, by an update or by removing the dependency, within **7 days** of a fix
being available when it is critical or high, and within **30 days** otherwise. Other updates are reviewed at least once a
month. Dependabot reports both. A self-hosted deployment gets them by [upgrading](/docs/self-hosting/upgrading/).

## Checks on the code

Every commit to the main branch and every pull request runs:

- `pnpm audit` on what ships, formatting, lint and an unused-code check;
- the unit and end-to-end tests, with minimum test coverage on the code most requests go through;
- the SDK tests for Rust, Swift, Godot and C and C++;
- **actionlint** and **zizmor** on the workflow files themselves. Every action is pinned to a commit. The test
  workflow can read the code and nothing else. The SDK release workflow reads the code too, except its last job, which
  has `contents: write` to attach the built archives to a GitHub release.

These checks find problems. They don't prove there are none. No independent penetration test has been done.

## Your own deployment

The [security checklist](/docs/self-hosting/security-checklist/) lists what to set on your own domain, with OWASP's guides.

## Reporting a problem

Report vulnerabilities privately through [a GitHub security advisory]({{fact:contact_security}}). Don't use a public issue.
The rules, scope and safe harbour are in [responsible disclosure](/trust/responsible-disclosure/). Bug bounty:
{{fact:bug_bounty}}.

A `security.txt` file is at [/.well-known/security.txt](/.well-known/security.txt).

More: [trust centre](/trust/), [GDPR](/trust/gdpr/), [data retention](/trust/data-retention/).
