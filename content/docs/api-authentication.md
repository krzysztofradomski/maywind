---

title: Authentication and tokens
description: How to call the Maywind REST API: API tokens that start with mw_, their roles, games, write setting and expiry, and what they can never do.
section: REST API
order: 1
---

The REST API reads game metrics and manages members and tokens. It is free on every deployment, and the admin itself uses it.
Every route is in the [REST API reference](/docs/api/), which is generated from the same route table that checks access.

## Ways to sign in

- **An API token**, sent as `Authorization: Bearer mw_…`. For scripts and agents.
- **The admin token**, `ADMIN_TOKEN`, sent the same way. The break-glass owner.
- **A session cookie**, `__Host-mw_session` (`mw_session` on a localhost dev server), from signing in to the admin.

`GET /api/openapi.json` returns the OpenAPI 3.1 reference without signing in.

A route answers **401** without a token, **403** when the token's role is not enough, and **400** with
`{ "error": "…" }` saying what to fix.

## A first call

Read daily active installs. Replace `GAME_ID` with one of your token's games and `mw_…` with the token:

```bash
curl 'https://your-maywind.example/api/games/GAME_ID/metrics/dau?from=2026-12-01&to=2026-12-04' \
  --header 'Authorization: Bearer mw_…'
```

## Make a token

On **Tokens**, while signed in. The token starts with `mw_…`, is shown once, and is stored only as a SHA-256 hash. Copy it
before dismissing it. Choose:

- a **role** no higher than yours: viewer, editor, admin or owner
- the **games** it may use, within yours
- whether **writes** are allowed
- an optional **expiry**

You can revoke it on Tokens.

## What a token can do

A token never has more access than its member has now. Reducing the member's role or games reduces the token's access too, and
disabling the member stops it. Tokens made with the admin token have no member to check against.

A token can read and, with writes allowed and the right role:

- save dashboards
- tune remote config and experiments
- manage games
- list members (with a role that has `manage_team`)
- revoke its member's tokens, and with `manage_team` other members' tokens within its access

Turning writes on does not add permissions to the chosen role.

## What a token can never do

- Invite, change or reset members, or create tokens.
- Make a share link or set up an alert or report. Those need a signed-in session or the admin token.

API tokens keep working without `ADMIN_TOKEN` set. Sessions need it.

## Rotation and leaks

- Revoke a token on the Tokens page, and make a new one.
- After the admin token leaks, change it and revoke every token that has no member. See [Members and roles](/docs/members/).
- Give each script its own token, with the lowest role and the fewest games that work, and an expiry.

## MCP

The [MCP server](/docs/ai/mcp/) takes the same tokens.

## The audit log

Every successful change through the API is in the audit log, with the token's member, or "admin token". See
[Members and roles](/docs/members/#the-audit-log).
