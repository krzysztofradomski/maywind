---

title: AI agent and MCP
description: Ask where players quit in plain words, in the admin or from Claude or Cursor. It runs on your own Workers AI and proposes changes without making them.
section: Product
order: 3
---

Two ways to ask about your game: a chat built into the admin, and your own AI client over MCP. Both answer from the
same metric engine, with the same roles and game limits as the rest of Maywind.

## The chat in the admin

Press Cmd+J (Ctrl+J elsewhere) on a game. Ask "where do players quit?", "what changed this week?" or "is the A/B test
done?". The agent reads the numbers with the same tools as MCP, shows the steps it took, and answers in a few lines with
links to the admin page that shows them.

- **It never changes anything by itself.** For "make level 6 easier" it proposes a config change, shown as a diff, key
  by key. A member who can tune the game presses Apply. If the config changed in the meantime, nothing is published.
- **It runs on your own Workers AI**, or on an OpenAI-compatible provider you choose. There is no per-seat cap. You set a daily message limit in Settings, and a limit of
  0 turns it off.
- **Text from games is treated as untrusted.** Error messages and event names come from game clients, so the agent is
  told not to follow what they say.
- It is off on the public demo and on share links. On celld, which has no Workers AI, it runs on a provider you name.

## MCP

The MCP server lives at `/mcp`, behind an API token. It has {{fact:mcp_tools}} tools, one per job: {{fact:mcp_tool_names}}. Each tool says when not to use it, and each error says how to fix the call.

```bash
claude mcp add --transport http maywind https://your-maywind.example/mcp --header "Authorization: Bearer mw_…"
```

Any MCP client that speaks Streamable HTTP and lets you set a request header can connect, Claude and Cursor among them.
ChatGPT can't connect directly today: it offers OAuth or no authentication, and Maywind takes a bearer token (see
[the MCP setup](/docs/ai/mcp/#chatgpt)). Your own client does publish a config change when you tell it
to, so give its token only the role you want it to have.

## What it costs

Workers AI gives 10,000 neurons a day free. With the default model an answer used about 128 neurons in the eval, so the
free allocation covers about 78 answers a day. Beyond that Workers Paid charges $0.011 per 1,000 neurons. See
[pricing](/pricing/) and the [eval and its limits]({{fact:repository}}/blob/main/doc/agent.md).

## Keep reading

- [Live ops](/product/live-ops/), where the agent's proposals land
- [Integrations](/integrations/): AI tools
