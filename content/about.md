---

title: About Maywind
description: Why Maywind exists, the principles it is built on, and who makes it. Source-available game analytics that runs in your own Cloudflare account.
section: Company
order: 1
---

Maywind is game analytics, remote config and A/B tests in one Cloudflare Worker that you run yourself. It is made for
indie developers and small studios.

## Why it exists

A small team that ships a game needs to know three things. Do players come back? Where do they stop? What broke? The tools
that answer those questions usually want your players' data on someone else's servers, a plan to pay for as the game
grows, or a week to learn. Maywind tries to answer the three questions in a few clicks, with your data in your own
account.

How it started is in [why I built Maywind](/story/).

## Principles

- **Your data stays yours.** Maywind runs in your Cloudflare account. A self-hosted deployment sends nothing about your
  game to us.
- **Store less.** No IP addresses, no user agents, nothing that identifies a device or a person. An install is a random
  id, and a player is only that id.
- **Say it in plain words.** The overview writes what changed in sentences. Every metric has its definition one click
  away. A test's verdict is a sentence, not a p-value.
- **Every feature, for everyone.** There are no feature tiers. You pay Cloudflare for what you use.
- **Claims match the code.** What these pages say Maywind does is meant to be true today. Things that don't exist aren't
  listed. Where a number is an estimate, the page says how it was made.
- **Source-available.** You can read, change and self-host the code, including for a commercial game. You can't sell it as
  a competing product or service. Each release becomes MIT-licensed two years after it is published.

## What it is made of

One Worker, one D1 database and one KV store. SDKs for web, Capacitor, Electron, Tauri, Rust, Swift, Godot and C and C++
that follow one contract. An admin app, a REST API, an MCP server and an agent that runs on your own Workers AI or a provider you name. It is
written in TypeScript, apart from the SDKs for native platforms.

## Who makes it

{{fact:maintainer}} makes and maintains Maywind. The code and its history are on
[GitHub]({{fact:repository}}). Maywind is young. Its history starts in December 2026, and the [changelog](/changelog/) is the record of what has
changed since.

Legal entity: {{fact:legal_entity}}.

## Get in touch

See the [contact page](/contact/) for where to send bugs, questions and private matters. Journalists should see the
[press kit](/press/).
