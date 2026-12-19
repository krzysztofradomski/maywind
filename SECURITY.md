# Security policy

If you find a security problem in Maywind, please report it privately before telling anyone else.

## How to report

Open [a private security advisory](https://github.com/krzysztofradomski/maywind/security/advisories/new). Only the
maintainer sees it. Don't use a public issue or pull request, and don't send it by email.

Include what you found, the steps to repeat it, the commit or release, and what an attacker could do with it. Leave out
real tokens and anything about a real player.

## Supported versions

Fixes land on `main`. There are no older release branches, so a self-hosted deployment gets a fix by updating to the
latest `main` and deploying again.

## Vulnerable dependencies

Fixed within 7 days of a fix being available when critical or high, and within 30 days otherwise. Other updates are
reviewed at least once a month.

## Scope

In scope: the code in this repository (the Worker, the admin app, the SDKs and the build scripts), and maywind.app and its
subdomains. Test on your own deployment, not on other people's data.

A game's public key is public by design: it ships in every build, and anyone who has it can send events to that game.
That alone is not a vulnerability. Getting past what the key allows is.

What is out of scope, the safe harbour for good-faith research and what to expect after a report are in the
[full policy](https://maywind.app/trust/responsible-disclosure/). There is no bug bounty, and answers are best effort.
