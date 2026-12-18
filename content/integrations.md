---

title: Integrations
description: What Maywind works with today. SDKs for web, mobile, desktop and native engines, MCP clients, data tools, Slack, Discord, webhooks and email.
section: Product
order: 6
---

This list holds only what exists in Maywind today. Nothing here is planned. Maywind reaches other tools through open
formats (JSON, NDJSON, MCP and signed webhooks) rather than through a marketplace of plugins.

## SDKs

| Platform                                   | How                                | Page                                 |
| ------------------------------------------ | ---------------------------------- | ------------------------------------ |
| Web and itch.io                            | TypeScript SDK                     | [Web games](/solutions/web/)         |
| Capacitor (iOS, Android)                   | TypeScript SDK, detected as an app | [Mobile](/solutions/mobile/)         |
| Electron                                   | TypeScript SDK, detected as an app | [PC and Steam](/solutions/pc-steam/) |
| Tauri                                      | TypeScript SDK, detected as an app | [PC and Steam](/solutions/pc-steam/) |
| Rust (Bevy, macroquad, Fyrox)              | Rust SDK                           | [Native engines](/solutions/native/) |
| Swift (iOS, iPadOS, macOS, tvOS, visionOS) | Swift SDK                          | [Mobile](/solutions/mobile/)         |
| Godot 4.2+                                 | Godot add-on                       | [Native engines](/solutions/native/) |
| C and C++                                  | C and C++ SDK                      | [Native engines](/solutions/native/) |

## AI tools

| Tool                                                           | How                                                                            |
| -------------------------------------------------------------- | ------------------------------------------------------------------------------ |
| Claude, Cursor and any other MCP client that can send a header | The MCP server at `/mcp`, behind an API token                                  |
| The built-in agent                                             | The chat in the admin, on your own Workers AI or an OpenAI-compatible provider |

ChatGPT can't connect directly today: it offers OAuth or no authentication, and the MCP server takes a bearer token. The
[MCP setup](/docs/ai/mcp/#chatgpt) says more.

See [AI agent and MCP](/product/ai/) for the {{fact:mcp_tools}} tools.

## Data

| Tool                 | How                                                                    |
| -------------------- | ---------------------------------------------------------------------- |
| R2                   | The daily export through a binding, or R2's S3-compatible API          |
| Amazon S3            | The daily export                                                       |
| Google Cloud Storage | The daily export, through its S3-compatible interface with an HMAC key |
| BigQuery             | Load the exported files from Google Cloud Storage                      |
| DuckDB               | Read the exported files from the bucket                                |
| ClickHouse           | Read the exported files with the `s3()` table function                 |
| Metabase             | Through a DuckDB file and a community DuckDB driver                    |
| Anything with HTTP   | The [REST API](/docs/api/), CSV and NDJSON downloads                   |

The recipes are in the [data guide]({{fact:repository}}/blob/main/doc/data.md). They are written out and the
loading steps are described there, but the warehouse tools themselves are run by you.

## Notifications

| Channel | Target                                                                     |
| ------- | -------------------------------------------------------------------------- |
| Email   | Through Cloudflare Email Service. It needs setup, and it is off on celld   |
| Slack   | An incoming webhook address                                                |
| Discord | A webhook address                                                          |
| Webhook | Any public `https` address that takes a JSON POST, signed with HMAC-SHA256 |

Alerts and scheduled reports send to these channels. A webhook is signed and carries a timestamp, so your receiver can
check who sent it.

## Advertising

Maywind doesn't connect to an ad network. A game reports an ad event with `ad()` and names any network, and Maywind
shows ads shown and ad revenue.

```ts
maywind.ad("level_end", "show", { network: "admob", revenue: 0.01 });
```

AdMob is the example used in the docs. Any other network works the same way, because the game makes the call.

## Missing something?

Tell us on [GitHub Discussions]({{fact:contact_questions}}). The REST API and the signed webhook cover most of what an
integration would need.
