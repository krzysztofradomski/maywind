---

title: Sign in with Cloudflare Access
description: Let Cloudflare Access decide who can open the admin, with Google, GitHub or a one-time PIN, instead of passwords.
section: Self-hosting
order: 7
---

By default members sign in with an email and a password. With **Cloudflare Access** in front of the admin's address,
Access decides who gets in instead: Google, GitHub, Microsoft, a one-time PIN sent by email, or anything else your Zero
Trust organization offers. Maywind then has no passwords, no invite links and no sessions of its own. Access is free for
up to 50 users.

## How it works

Access adds a signed token to every request it lets through. The Worker checks it against your team's published keys:
it must be for your Access application, signed by your team, and not expired. It then reads the email in the token
and finds the member with that email. Their role and games are the ones on the Team page, as before.

- **The first owner.** Getting through Access makes no one a member. On a deployment with no members yet, the sign-in
  page shows the one command that adds you as the owner with the admin token. It goes to the event address, which
  Access doesn't guard.
- **Adding someone.** Add them on the Team page with the email they sign in to Access with, and make sure your Access
  policy lets that email in too. There's no link to send.
- **Someone Access lets in who isn't a member** sees a page saying so, and nothing else.
- **Signing out** ends the Access session too.

## Set it up

1. In the Cloudflare dashboard, open **Zero Trust**. The first time, choose a team name: your team domain is
   `<team name>.cloudflareaccess.com`.
2. Under **Access > Applications**, add a **Self-hosted** application for the admin's address, for example
   `maywind.example.com`. Add a policy that allows the people who should get in, for example their emails.
3. Copy the application's **Application Audience (AUD) Tag** from its overview.
4. In `wrangler.jsonc`, set the two variables, and deploy:

   ```jsonc
   "ACCESS_TEAM_DOMAIN": "yourteam.cloudflareaccess.com",
   "ACCESS_AUD": "<the AUD tag>"
   ```

5. Open the admin's address. Access asks you to sign in. The first time, the page shows a `curl` command that adds you
   as the owner with the admin token: run it, and reload.

## What stays outside Access

Access guards a whole address, and scripts, AI agents and people opening a share link can't sign in to it. Keep them on
an address Access doesn't guard: the event address (`INGEST_URL`), which games already send to.

- **API tokens and MCP.** Send API tokens to the event address, for example `https://in.example.com/api/...` and
  `https://in.example.com/mcp`. The Setup page's MCP command already uses it.
- **Share links** are made on the event address.
- **Games** send events there, as always.

On the event address the admin's own pages show only the note about Access.

## If you're locked out

The admin token doesn't open the admin while Access is on: it works only as an `Authorization: Bearer` header, for
scripts and the job runner. To get in without Access, empty `ACCESS_TEAM_DOMAIN` and `ACCESS_AUD`, deploy, and sign in
with the admin token.
