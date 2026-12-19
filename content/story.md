---

title: Why I built Maywind
description: How Maywind started: one evening in December 2026, a cooking game, and a question Cloudflare's visitor counter couldn't answer.
section: Company
order: 2
---

On 2 December 2026 I was working on The Lava Ladle, a game about cooking monsters. Cloudflare told me how many people
opened its website. I wanted to know what they did in the game after that, and whether I could count the iOS version too.

I looked at GameAnalytics, then at tools I could host myself. My games already run on Cloudflare, so I wanted something
like GameAnalytics there, in my own account, for all of my games at once. I decided to try building it.

## The first weeks

I build with AI coding agents, and they write most of the code. On the first day I opened the folder and found no tests
for the main engine. Now every fix has to start with a failing test. That and the other rules are
[in the repository]({{fact:repository}}/blob/main/AGENTS.md).

On 12 December I connected my games. A week later I was looking at The Lava Ladle's page, and it showed the same number
for active players and new players. I thought it was a bug. It wasn't: the game had been connected for a week, so everyone
was new.

The same page told me that players stop at the first milestone, hiring a helper, and that its "win rate is 100%". You
can't lose at hiring a helper. I had both texts changed that day.

## Where it is now

Maywind is free and you can run it in your own Cloudflare account. I use it for
[my own games](/showcase/). It is a few weeks old, so you will probably find something odd. When you do,
[write to me](/contact/).

{{fact:maintainer}}

The facts without the story are on the [About page](/about/).
