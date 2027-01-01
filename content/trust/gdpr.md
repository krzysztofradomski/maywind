---

title: GDPR
description: How Maywind's design fits the GDPR. What it processes, who is the controller and the processor, and how erasure and retention work. Not legal advice.
section: Trust
order: 1
---

This page describes how Maywind works so you can judge it against the GDPR. It is not legal advice, and it is not a
promise that your use of Maywind complies. Ask a lawyer about your own game.

## What Maywind processes

- A random **install id**. It is not tied to a device or a person. One person on two devices is two installs.
- The game version, the OS and the runtime (`browser` or `app`), as single words.
- A two-letter **country** from Cloudflare's lookup.
- For web games, the **site or campaign** a player's first visit came from: a host like `itch.io`, or the link's
  `utm_source`. Don't put a person's name or address in a `utm_source`.
- The events and fields your game chooses to send.

It does not store IP addresses or user agents. Whether a random install id is personal data depends on the law you work
under and on what else you can link it to. Treat it with care, and don't send names, emails or other identifiers in
event fields or error text.

## Who is the controller

**When you self-host**, you, the studio, are the controller of the data your game collects. Cloudflare is your processor
for the Worker, D1 and KV in your own account, under your agreement with Cloudflare. Maywind the project never receives
your game's data.

**For a hosted Maywind**, Maywind would act as a processor for the studio, under a data processing agreement. Hosted
plans: {{fact:hosted_plans}}. The [draft DPA](/legal/dpa/) describes the intended terms.

## Player rights

- **Erasure.** Show `installId()` in your game's privacy screen. When a player sends you their id, use Erase an install on
  the game's Setup page. It deletes that install's events, first-seen record, A/B assignments and segment membership in
  that game, and can't be undone. The audit log keeps a SHA-256 of the id, not the id. Events you already exported to
  your own bucket are yours to delete there.
- **Access and export.** Maywind has no lookup by install. To give a player their events, page through all of the
  game's events with the [raw events API](/docs/data/raw-events/), at most 92 days a request, and keep the ones with their
  install id yourself. The downloads on the Data page hold the same events, unfiltered too.
- **Opt-out.** `optOut(true)` stops sending and deletes the queued events. The SDK remembers the choice.
- **Retention.** You choose how long each game keeps its events. See [data retention](/trust/data-retention/).

## What you still do

Tell players what you collect, in your own privacy notice. Decide your legal basis. Keep personal data out of event
fields and error text. Delete data in your own bucket and warehouse. Sign the agreements you need with Cloudflare.

More: [sub-processors](/trust/subprocessors/), [COPPA](/trust/coppa/) and the [security page](/security/).
