---

title: Costs
description: What the agent costs in Workers AI neurons, how the free daily allocation covers it, and how the daily limits keep it in check.
section: AI
order: 3
---

The agent spends the Workers AI **neurons** of the Cloudflare account the Worker runs in. With `AI_BASE_URL` set it spends
none: the provider you named bills its own account, and the daily limits below are what keeps that in check. MCP does not use Workers AI at all:
your own AI client pays for its own model.

## The numbers

Cloudflare gives 10,000 neurons a day free, on Workers Free and Paid, reset at 00:00 UTC. On Workers Paid, more costs $0.011
per 1,000 neurons. These were read from [Cloudflare's Workers AI pricing](https://developers.cloudflare.com/workers-ai/platform/pricing/)
on 2026-12-08. Check the page for today's price.

A question costs its tokens, summed over its rounds, at the model's rate. With the default model, `@cf/google/gemma-4-26b-a4b-it`
(9,091 neurons per million input tokens and 27,273 per million output), the eval's answers averaged 128 neurons in the first
run and 123 in a rerun. So the free allocation covers about 78 answers a day.

When the allocation is used up, the agent says so and answers again after 00:00 UTC. On Workers Paid, it keeps answering and
you pay for the neurons.

## Keeping it in check

**Settings → AI** shows the model, today's messages and tokens, and sets the limits:

- messages a day for the deployment (default 200)
- messages a day for each member, with their API tokens (default 50)

A message is one answered question. Each limit is a whole number from 0 to 100,000, and 0 turns the agent off. The counts start
again at 00:00 UTC. A chat that gets no answer is not counted.

The limits count messages, not neurons. Set them with the model's price in mind: 200 messages at 128 neurons is about 25,600
neurons, which is more than the free 10,000.

## Other models

Other models cost more per answer, or did not work. In the eval of 2026-12-08, only the default scored 9 of 10. Another model
named in `AI_MODEL` may do worse, or cost more, or fail to return tool calls.

## Where the agent's costs show up

- Workers AI neurons: the agent spends your Cloudflare account's. Settings → AI shows today's messages and tokens.
- D1 reads: each chat is one Worker invocation, and Workers Free allows 50 D1 queries in one. Each tool's worst case is reserved
  before it runs, and the total stays within the limit.

See [Limits and costs](/docs/self-hosting/limits/) for the rest of the deployment.
