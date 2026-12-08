---

title: Responsible disclosure
description: How to report a security problem in Maywind privately, what is in scope, the safe harbour for good-faith research, and what you can expect back.
section: Trust
order: 6
---

If you find a security problem in Maywind, please tell us privately before anyone else.

## How to report

Open [a private security advisory on GitHub]({{fact:contact_security}}). Only the maintainer sees it. Don't post it in a
public issue, a Discussion or on social media, and don't send it by email.

Include what you found, the steps to repeat it, the commit or release, and what an attacker could do with it. If you can,
suggest a fix.

## Scope

In scope:

- The code in the repository: the Worker, the admin app, the SDKs and the build scripts.
- The deployments Maywind runs itself: maywind.app and its subdomains.

Out of scope:

- Your own deployment's settings, and Cloudflare itself. Report problems in Cloudflare to Cloudflare.
- Reports from automated scanners with no real impact, and missing headers with no attack behind them.
- Denial of service by sending a lot of traffic.
- Social engineering of the maintainer or of players.
- Problems that need an already compromised admin token or device.

## Safe harbour

Maywind will not take legal action over research that follows these rules: you act in good faith, you test only your own
deployment or an account you made for the purpose, you don't read, change or keep other people's data, you don't disrupt
the service, and you give us reasonable time to fix the problem before you tell anyone. This is a statement of intent by
the maintainer. It can't bind other people, such as Cloudflare.

## What to expect

{{fact:support_response}} The maintainer will try to say when your report has been read and, if it is real, when it is fixed, and will credit
you in the changelog if you want that.

Bug bounty: {{fact:bug_bounty}}. There is no payment for reports.

The same contact is listed in [/.well-known/security.txt](/.well-known/security.txt). More about how Maywind is built:
[security](/security/).
