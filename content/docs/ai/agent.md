---

title: The agent
description: The chat in the admin that answers questions about one game from its numbers on your own Workers AI, and proposes config changes for a person to apply.
section: AI
order: 1
---

The **agent** is a chat in the admin that answers questions about one game from its numbers. It runs on the deployment's own
Workers AI, so there is no per-seat message cap: you set a daily limit.

## Use it

Press ⌘J (Ctrl+J elsewhere) on a game, or use the sidebar button. Ask "where do players quit?", "what changed this week?" or
"is the A/B test done?". It reads the game's numbers with the same tools as [MCP](/docs/ai/mcp/), shows the steps it took, and
answers in a few lines with links to the admin page that shows them.

On a finding or a chart, **Ask about this** opens the chat with the question filled in.

## It proposes, a person applies

The agent never changes anything. For "make level 6 easier" it makes a **proposal**: a diff against the live config, key by
key and rule by rule, with **Apply** and **Dismiss**.

- A member who can tune the game (an editor, admin or owner) presses Apply. That publishes it as that person, through the same
  version-guarded route as the Config page, with the note `Agent:` followed by the proposal's summary. The audit log shows the person, not the agent.
- If someone published in the meantime, the card says so and Apply is off. If it happens after the card was drawn, the config
  route refuses, nothing is published, and you ask the agent for a fresh proposal.
- A viewer can ask but gets no Apply button. A proposal for a viewer is refused when it is made.
- It proposes config only. It does not create experiments, change alerts or edit dashboards.

## What it knows

- One game at a time. It cannot read another game, and says so.
- The tools are `get_game_report`, `get_metric`, `search_errors`, `get_game_config`, `get_experiment` and
  `propose_config_change`. They are the MCP tools, forced to the chat's game and checked with the caller's role.
- A question gets at most 6 model calls. If it needs more, the agent says "I couldn't answer that in 6 rounds of looking things
  up", with the steps it took. Ask about one metric over one period.
- It reads the last 8 turns of the conversation. The conversation lives in the browser tab's session storage, one per game. A
  reload keeps it, closing the tab drops it, and **New chat** clears it. It is only for the member who had it: when their
  session ends, or someone else is signed in, it is cleared.

## Safety

- Error messages, stage names and event names come from game clients. Every tool result is marked as untrusted text, and the
  agent is told not to follow what it asks. Even if a model obeys it, the most it can do is propose, and a person reads the
  proposal first.
- An answer is drawn as text with bold, lists and code only. Its links work only when they go to this game's pages.
- It is not on the public demo, and not on share links.

## Who can use it

Any member who can read the game, so viewers too. Apply needs the right to tune the game. An API token can call it, and a
member's tokens share that member's daily limit.

## Turn it on or off

- The agent needs the `ai` binding in `wrangler.jsonc`: `"ai": { "binding": "AI" }`. It is already there. Deploy again after
  adding it. Without it, the chat button explains how to enable it.
- `AI_MODEL` names the Workers AI model. Empty uses the default.
- **Settings → AI**, for owners and admins with access to every game, sets two daily limits: 200 messages for the deployment and
  50 for each member (shared with the API tokens they made). A limit of 0 turns the agent off.
- To use another provider instead, set `AI_BASE_URL` to its OpenAI-compatible API (like `https://api.openai.com/v1`, or a
  local Ollama's `http://10.0.0.5:11434/v1`), the secret `AI_API_KEY` to its key, and `AI_MODEL` to one of its models that
  calls tools. It then wins over the binding; your questions and the numbers the agent reads go to that provider.
- celld has no Workers AI, so there the agent needs `AI_BASE_URL`. Locally, `pnpm run dev` has no Cloudflare login, so the agent
  cannot answer. `pnpm run dev -- --ai` connects it to your account.

## What it gets wrong

The agent can be wrong with real numbers. It checks which tools ran and that its numbers came from a tool, but it cannot
check that the answer is right: an answer can name the wrong item from real numbers. Check what matters in the admin. The links
in an answer go to the page that shows them.

- Long tool results are shortened, so ask for a metric with fewer days or a breakdown to see the rest.
- A model may work out an average or a difference no tool gave. Ask for the number from a metric.
- Only the default model passed the eval. Models that return tool calls as text, or often return no text, do not work with it.

## Troubleshooting

- **The chat says Workers AI isn't connected.** Add the `ai` binding and deploy again. Locally, use `pnpm run dev -- --ai`.
- **"Today's free Workers AI allocation is used up".** Wait for 00:00 UTC, or move to Workers Paid.
- **"Workers AI is busy".** Cloudflare is out of capacity. Try again in a minute.
- **"Workers AI has no model …".** `AI_MODEL` names a model that is not in the catalogue. Set it to another, or empty.
- **"You've used today's N agent messages".** Raise the limit in Settings → AI, or wait for 00:00 UTC.
- **"I couldn't put an answer into words".** The model returned no text. Ask again, narrower.
- **The card says the config changed, and Apply is off.** Someone published after the proposal. Ask again.
- **No chat button.** It is hidden on the demo, on share links and when no game is open.
