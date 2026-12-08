---

title: MCP server
description: Connect Claude, Cursor and other MCP clients to your Maywind to ask about a game and tune its config, with the eight tools and setup for each client.
section: AI
order: 2
---

Maywind has an MCP server. Claude, Cursor and other AI clients can answer "where do players quit?" and tune the config, from
the same numbers the admin shows.

The server is at `/mcp` on your deployment, for example `https://your-maywind.example/mcp`. It needs an API token or the admin
token. Its tools follow the same role and game limits as the admin API. It is stateless JSON over Streamable HTTP, and speaks
protocol versions 2025-03-26 to 2025-11-25. It does not use OAuth: you send a token in an `Authorization: Bearer` header.

## Make a token first

Create an API token on **Tokens** while signed in. It starts with `mw_`, is shown once, and is stored only as a hash. Choose:

- a **role** no higher than yours: a viewer token can only read
- the **games** it may see
- whether **writes** are allowed: needed for `update_game_config` and `set_up_game`
- an optional **expiry**

A token never has more access than its member has now. See [Authentication and tokens](/docs/api-authentication/).

Give an MCP client the least role it needs. A client does publish when you tell it to.

## The tools

There are eight, one per job.

| Tool                 | The question it answers                                                                                                                                                                           |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `get_game_report`    | How is my game doing? Where do players quit? Did the new version help?                                                                                                                            |
| `search_errors`      | What's crashing, and is it fixed in the latest version?                                                                                                                                           |
| `get_metric`         | How is one number changing? Any of the 67 metrics, by day or hour, with a breakdown (platform, version, country and, where it applies, name, status, item or event field) and an optional segment |
| `list_games`         | Which games are there?                                                                                                                                                                            |
| `get_game_config`    | What are the game's live settings, rules and experiments, with each one's audience and traffic?                                                                                                   |
| `get_experiment`     | Did the test work? An experiment's plan, results and verdict, the same as the admin shows.                                                                                                        |
| `update_game_config` | Change settings, or replace the config's rules, without a new build. Needs the version you read, so two editors cannot overwrite each other.                                                      |
| `set_up_game`        | Add Maywind to a new game. Safe to retry with the same `idempotency_key`.                                                                                                                         |

The [metrics reference](/docs/metrics/) says which metric id to give `get_metric`.

## Set up a client

The steps below were read from each vendor's own documentation on 2026-12-09. Vendors change their screens, so if a step does
not match, trust the vendor's page.

### Claude Code

```bash
claude mcp add --transport http maywind https://your-maywind.example/mcp --header "Authorization: Bearer mw_…"
```

Add `--scope project` to write it to a shared `.mcp.json`, or `--scope user` to use it in every project. Run `/mcp` to check
the status. A bad token shows as failed with the HTTP status, such as 401.

To keep the token out of the file, use an environment variable in `.mcp.json`:

```json
{
	"mcpServers": {
		"maywind": {
			"type": "http",
			"url": "https://your-maywind.example/mcp",
			"headers": { "Authorization": "Bearer ${MAYWIND_TOKEN}" }
		}
	}
}
```

Claude Code's own documentation: [Connect Claude Code to tools via MCP](https://code.claude.com/docs/en/mcp).

### Claude on the web and desktop (custom connector)

Custom connectors can send a fixed key. Claude connects from Anthropic's cloud, so the server must be reachable from the public
internet, on the standard HTTPS port 443. A deployment on a Cloudflare hostname qualifies. A celld deployment on a private
network does not, unless you allow Anthropic's addresses.

1. Go to **Customize → Connectors**, press **+ Add**, and choose to add a custom connector.
2. Enter the URL, `https://your-maywind.example/mcp`.
3. Under the sign-in method, choose **API key** and paste the `mw_…` token.
4. Under **Send as**, choose **Authorization: Bearer**, which adds the "Bearer" prefix for you.
5. Press **Add**.

Free plans are limited to one custom connector. On Team and Enterprise, an owner adds it under Organization settings →
Connectors, and everyone then shares the same token, so use a viewer token. See Anthropic's
[custom connectors guide](https://support.claude.com/en/articles/11175166-get-started-with-custom-connectors-using-remote-mcp).

### Cursor

Cursor reads an `mcp.json`, in a project's `.cursor/` folder or in `~/.cursor/` for every project. Give the server a `url` and
a `headers` entry. Cursor can read an environment variable written `${env:NAME}`, so the token stays out of the file:

```json
{
	"mcpServers": {
		"maywind": {
			"url": "https://your-maywind.example/mcp",
			"headers": { "Authorization": "Bearer ${env:MAYWIND_TOKEN}" }
		}
	}
}
```

Cursor's documentation pages moved while this was written, so check its current
[MCP documentation](https://cursor.com/docs/mcp) for where the settings screen is now.

### ChatGPT

ChatGPT adds a custom MCP server from its plugins page (**Add custom MCP server**), with a name, a server URL and an
authentication choice. As documented on 2026-12-09, the choices are OAuth, no authentication, or a mix of the two. A bearer
token or API key is not one of them, and Maywind's MCP server does not do OAuth.

So **ChatGPT cannot connect to Maywind directly today.** Do not work around it by serving MCP without a token. Maywind refuses
unauthenticated MCP calls, and it should. If OpenAI adds fixed-header authentication, the setup will be the same as Claude's
connector: the URL and an `Authorization: Bearer mw_…` header. Check OpenAI's
[developer mode guide](https://developers.openai.com/api/docs/guides/developer-mode) for the current options.

### Other clients

Any client that speaks Streamable HTTP and lets you set a request header can use Maywind. Give it:

- the URL, `https://your-maywind.example/mcp`
- the header `Authorization: Bearer mw_…`

To check a connection by hand:

```bash
curl https://your-maywind.example/mcp \
  --header "Authorization: Bearer mw_…" \
  --header "Content-Type: application/json" \
  --data '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'
```

The server rejects a browser request whose `Origin` is not its own address, as a guard against DNS rebinding.

## Try it

Once connected, ask:

- "How is Paper Kites doing this month?"
- "Where do players quit?"
- "What is crashing, and is it fixed in the latest version?"
- "Did the level 6 test work?"
- "Make level 6 easier." This changes the config, so it needs a token with writes and the editor role or above. The client
  reads the config, then sends the change with the version it read.

## Safety

Error messages and event names come from game clients, so tool results mark them as untrusted text, and control characters
are stripped when events arrive. A client that can write config can still be misled by what it reads. Prefer a read-only
token unless you want the client to change things, and watch the [audit log](/docs/members/#the-audit-log). Every change
through MCP is recorded in it.

The admin's own [agent](/docs/ai/agent/) offers the read tools and, in place of `update_game_config`, `propose_config_change`.
A model there never publishes by itself.
