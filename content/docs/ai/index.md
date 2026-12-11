---

title: AI
description: Ask questions about your game in the admin's chat, or from Claude, Cursor and other MCP clients, and let an agent propose config changes.
section: AI
order: 0
---

There are two ways to ask a question about a game in plain words. Both answer from the same metric engine, with the same
roles and the same game limits as the rest of the admin.

- **The agent** is the chat built into the admin. It runs on your deployment's own Workers AI, or on an OpenAI-compatible
  provider you name.
- **The MCP server** lets your own AI client, such as Claude, Cursor or any other MCP client, read the game and tune its config.

## In this section

- [x] [The agent](/docs/ai/agent/): the chat in the admin, what it can and cannot do
- [x] [MCP server](/docs/ai/mcp/): the {{fact:mcp_tools}} tools, and setup for Claude, Cursor and other clients (ChatGPT can't connect directly yet)
- [x] [Costs](/docs/ai/costs/): neurons, daily limits and what they cost

## The rule both share

Neither changes anything by itself on a person's behalf without a person in the loop. The agent proposes a config change as a
diff and a member presses Apply. An MCP client publishes only when you tell it to, with the role of the token you gave it. So
give an MCP client a token with exactly the role you want it to have.

Error messages and event names come from game clients, so every tool result marks them as untrusted text.
