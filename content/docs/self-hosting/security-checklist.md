---

title: Security checklist
description: The ten things that matter most when you run Maywind on your own domain, from the admin token to TLS and backups, with OWASP guides for each.
section: Self-hosting
order: 8
---

Maywind's code handles sessions, roles and input checks. This page covers what only you can set on your own domain, the most
important first. It is based on our own security reviews of the code, not on an independent audit.

## The short version

- [ ] A long, random `ADMIN_TOKEN`, kept in a password manager
- [ ] Two-factor sign-in on Cloudflare and GitHub
- [ ] Cloudflare Access in front of the admin
- [ ] Separate addresses for games and for the admin
- [ ] HTTPS only, TLS 1.2 or newer, and DNSSEC
- [ ] The `workers.dev` and preview addresses off
- [ ] The lowest role that works for each member and token
- [ ] Nothing important decided by game data alone
- [ ] Updates deployed soon after they come out
- [ ] Usage watched, and a backup you can restore

## 1. Make the admin token long and random

`ADMIN_TOKEN` is the most important secret you have. It opens every game, and it signs every member's session. The sign-in form
limits guesses, but the token also works as an API header, where Maywind doesn't. A long random value can't be guessed; a
phrase you made up might be.

```bash
openssl rand -hex 32
```

Store it as a secret, never in `wrangler.jsonc` or the repository:

```bash
pnpm exec wrangler secret put ADMIN_TOKEN
```

Use it to add yourself as an owner, then keep it for emergencies. If it leaks, change it, which signs everyone out, and revoke
every API token that has no member. See [Members and roles](/docs/members/#the-admin-token).

Guide: [OWASP on managing secrets](https://cheatsheetseries.owasp.org/cheatsheets/Secrets_Management_Cheat_Sheet.html).

## 2. Protect your Cloudflare and GitHub accounts

Anyone in your Cloudflare account can read the database and replace the Worker, whatever Maywind allows. If GitHub deploys for
you, the same is true of anyone who can push to the repository.

- Turn on [two-factor sign-in at Cloudflare](https://developers.cloudflare.com/fundamentals/user-profiles/2fa/), and on GitHub.
- Give a deploy script an [API token](https://developers.cloudflare.com/fundamentals/api/get-started/create-token/) with only the
  permissions it needs, not your global key.
- Remove people who have left.

Guide: [OWASP on multifactor authentication](https://cheatsheetseries.owasp.org/cheatsheets/Multifactor_Authentication_Cheat_Sheet.html).

## 3. Put Cloudflare Access in front of the admin

Maywind's own passwords have no second factor. With Access, members sign in through Google, GitHub or a one-time PIN, and your
identity provider's rules apply. Strangers never reach the admin's sign-in page. Follow
[Sign in with Cloudflare Access](/docs/self-hosting/cloudflare-access/).

When someone leaves, disable them on the **Team** page as well as in Access. That stops them, and the tokens they made, at once.

Guide: [OWASP on authentication](https://cheatsheetseries.owasp.org/cheatsheets/Authentication_Cheat_Sheet.html).

## 4. Use two addresses

Give games one address, such as `in.example.com`, and the admin another, such as `maywind.example.com`. Then you can guard the
admin without getting in the way of games. [Deploy to Cloudflare](/docs/self-hosting/deploy/#your-own-hostnames) shows how.

Never put Access, a bot check or a challenge page on the event address. A game can't answer one, so its events would be lost.

The event address still answers API requests. They need a token there, as everywhere.

## 5. Allow only modern HTTPS

Maywind sends HSTS, which keeps browsers on HTTPS for a year. These settings belong to your domain in the Cloudflare dashboard:

| Setting                                                                                                          | Where                       | Value |
| ---------------------------------------------------------------------------------------------------------------- | --------------------------- | ----- |
| [Always Use HTTPS](https://developers.cloudflare.com/ssl/edge-certificates/additional-options/always-use-https/) | SSL/TLS → Edge Certificates | On    |
| [Minimum TLS Version](https://developers.cloudflare.com/ssl/edge-certificates/additional-options/minimum-tls/)   | SSL/TLS → Edge Certificates | 1.2   |
| [DNSSEC](https://developers.cloudflare.com/dns/dnssec/)                                                          | DNS → Settings              | On    |

They apply to the whole domain, so check your other sites on it first. If your domain is registered somewhere else, DNSSEC also
needs a record added there.

Guide: [OWASP on TLS](https://cheatsheetseries.owasp.org/cheatsheets/Transport_Layer_Security_Cheat_Sheet.html).

## 6. Turn off the addresses you don't use

Once your own hostnames work, switch off the Worker's
[`workers.dev` address](https://developers.cloudflare.com/workers/configuration/routing/workers-dev/) and its preview addresses.
Your domain's settings don't cover them. First make sure no released game sends events to the `workers.dev` address. Then add
this to `wrangler.jsonc` and deploy:

```jsonc
"workers_dev": false,
"preview_urls": false,
```

If you don't use the demo game, set `DEMO_READ_ONLY` to `true`: its key is public.

## 7. Give the least access that works

- Make most people viewers or editors, limited to their games.
- Give each script its own [API token](/docs/api-authentication/), with an expiry, and allow writes only if it needs them.
- Connect AI agents with a read-only token. Event names and error messages come from game clients, so they may hold text written
  to mislead an agent. Let a person publish the changes.
- Give share links an expiry, and revoke old ones.
- Read the [audit log](/docs/members/#the-audit-log) now and then. Look for tokens and members you don't recognise.

Guides: [OWASP API Security Top 10](https://api-security.owasp.org/editions/2023/en/0x11-t10/) and
[OWASP Top 10 for LLM applications](https://genai.owasp.org/llm-top-10/).

## 8. Don't trust game data on its own

A game's key is public because it ships inside the game. Anyone can copy it and send made-up events, purchases included. That is
how every analytics SDK works, and it has consequences:

- Never hand out rewards, rank players or count income from events alone. Check purchases with the store.
- Look at an experiment's numbers before you roll out a winner.
- Put no secrets in remote config: anyone with the key can read it.
- Send no personal data in events. See [Privacy and opt-out](/docs/privacy-and-opt-out/).

If someone abuses a key, [give the game a new one](/docs/game-keys/#give-a-game-a-new-key).

## 9. Keep it up to date

Security fixes reach you only when you deploy them. Watch the repository's security advisories on GitHub, read the
[changelog](/changelog/), and follow [Upgrading](/docs/self-hosting/upgrading/). Our own deadlines for vulnerable dependencies are
on the [security page](/security/).

Guide: [OWASP Top 10](https://top10.owasp.org/), which covers outdated software and supply chains.

## 10. Watch usage, and keep a backup

All your games share one database and one Cloudflare allowance. Maywind limits each sender and each game, but enough senders can
still use up the Free plan's day, and then every game's events are refused until it resets.

- Use Workers Paid for a game that matters, and set up [usage notifications](https://developers.cloudflare.com/notifications/).
- D1 can go back to any minute of the last 7 days on Free, or 30 on Paid, with
  [Time Travel](https://developers.cloudflare.com/d1/reference/time-travel/).
- For longer, save a copy. It holds your members' emails and password hashes, so keep it private:

  ```bash
  pnpm exec wrangler d1 export maywind --remote --output maywind-backup.sql
  ```

Guide: [OWASP on denial of service](https://cheatsheetseries.owasp.org/cheatsheets/Denial_of_Service_Cheat_Sheet.html).

## Test your own deployment

These are free and need only your address. Scan only domains you own.

- [Mozilla HTTP Observatory](https://developer.mozilla.org/en-US/observatory): security headers
- [SSL Labs](https://www.ssllabs.com/ssltest/): TLS and certificates
- [Internet.nl](https://internet.nl/): DNSSEC, TLS and IPv6

Behind Access, a scan of the admin's address sees Cloudflare's sign-in page, not Maywind. Scan the event address too.

For a full list to work through, use the [OWASP ASVS](https://asvs.owasp.org/). Our [self-assessment](/trust/asvs/) shows which
Level 1 requirements Maywind meets, and which ones depend on your settings.

Found a problem in Maywind itself? [Report it privately](/trust/responsible-disclosure/).
