# Run Maywind on your own machines with celld

[celld](https://github.com/denoland/celld) is an open-source daemon from Deno that runs a Cloudflare Workers
application on machines you run: the Worker, D1, KV and static assets, deployed from a Wrangler config. Each
database lives as SQLite on one node and is replicated to an S3-compatible, Google Cloud Storage or Azure Blob
bucket, so nodes can be replaced. Maywind runs on it unchanged except for the few things below.

Tested with celld 0.6.3, which is a beta.

## What is different from Cloudflare

| On Cloudflare                                                                                  | On celld                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| ---------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ratelimits` bindings limit event requests per game key, sign-in tries and share-link requests | celld has no rate limit binding. `src/limit.ts` counts in each Worker isolate instead, with the same limits (5000 requests per 10 s per key and 250 of them per address, 10 sign-in tries and 300 share-link requests per minute per address, 30 sign-in tries per minute per member email). Only real game keys are counted, and each limit keeps at most 10,000 counts (the oldest makes room for a new one), so memory stays bounded and a flood of addresses locks nobody out. With N nodes a key can get up to N times that: see the proxy below |
| `ADMIN_TOKEN` is a Worker secret                                                               | celld has no secret store. The token goes into the deployment's `vars` and so into the bucket. Anyone who can read the bucket already controls the whole fleet, so treat bucket credentials as admin credentials                                                                                                                                                                                                                                                                                                                                      |
| Country comes from Cloudflare's edge (`request.cf.country`)                                    | Your TLS proxy looks it up and sends it as the `x-client-country` header (two capital letters). Without it, country is empty                                                                                                                                                                                                                                                                                                                                                                                                                          |
| The sign-in limiter counts per `cf-connecting-ip`                                              | It counts per the last address in `x-forwarded-for`, the one your proxy added (an IPv6 caller per /64, so one host's spare addresses give it no extra tries; on Cloudflare too), and ignores `cf-connecting-ip`, which any caller could make up there. Without a proxy every caller shares one count                                                                                                                                                                                                                                                  |
| Cloudflare serves HTTPS and your custom domains                                                | celld serves plain HTTP. A proxy in front terminates TLS and owns the hostnames                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| The session cookie is `Secure` because the URL is `https:`                                     | Start nodes with `CELLD_TRUST_FORWARDED_HEADERS=true` and have the proxy send `X-Forwarded-Proto` and `Host`, so the Worker sees the `https:` address and keeps `Secure` on the cookie                                                                                                                                                                                                                                                                                                                                                                |
| KV reads are cached at the edge for 5 minutes                                                  | No edge cache: each event looks its game key up in KV. Correct, just one more internal hop                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| Webhooks can't reach a private network: Workers' `fetch` only goes out to the internet         | The Worker can reach whatever the node can. Maywind refuses webhook addresses that are private IPs or local names, but a public name can still resolve to a private address. Block the nodes' outbound traffic to private and link-local ranges (169.254.0.0/16 included) for the celld process, with the firewall or an egress proxy                                                                                                                                                                                                                 |
| The `ai` binding runs the admin's agent on Workers AI                                          | celld has no Workers AI. The binding is dropped. Set `AI_BASE_URL`, `AI_API_KEY` and `AI_MODEL` at deploy to run the agent on an OpenAI-compatible provider ([below](#the-agent)); without them `/api/me` says `features.ai: false` and the chat button says how to turn it on                                                                                                                                                                                                                                                                        |
| `env.hosted`, `observability`                                                                  | Not used. The `vars` at the top of `wrangler.jsonc` (`INGEST_URL`, `DEMO_HOST`, `DEMO_READ_ONLY`) work as they do on Cloudflare                                                                                                                                                                                                                                                                                                                                                                                                                       |

`scripts/celld.ts` turns `wrangler.jsonc` into the config celld accepts: it drops `ratelimits`, `secrets`, `env`,
`observability`, `ai` (and `routes`, `workers_dev`, `preview_urls` if you add them) and adds the token to `vars`, with
the export's S3 key and the agent's provider when they are set. You keep
one config. If you add a key to `wrangler.jsonc` that celld does not know, its deploy stops with an error, and a
unit test (`test/unit/celld.test.ts`) fails first.

## Install celld

The official installer puts `celld` in `~/.local/bin`:

```bash
curl -fsSL https://celld.dev/install.sh | sh
```

Or take the binary from a release and check that celld's own release workflow built it:

```bash
gh release download v0.6.3 -R denoland/celld -p 'celld-aarch64-apple-darwin.gz'
```

```bash
gh attestation verify celld-aarch64-apple-darwin.gz --repo denoland/celld
```

Unpack it onto your `PATH`, or into `.celld/bin/` in this project (gitignored), where the end-to-end test also looks.
Linux builds exist for x86-64 and ARM64, and there is a container image, `ghcr.io/denoland/celld`.

celld bundles the Worker with the `esbuild` it finds on `PATH`. This project has esbuild as a dev dependency, and
`pnpm run` puts it on `PATH`, so run the commands below through pnpm.

## Try it locally

```bash
pnpm run dev:celld
```

This builds the admin, writes `wrangler.celld-dev.json`, starts `celld dev` on http://127.0.0.1:9876 and applies
`migrations/`. Sign in with the token from `.dev.vars` (`dev` unless you changed it). Options go on to
`celld dev`: `pnpm run dev:celld --port 9000 --clean`.

`celld dev` keeps its state in `.celld/dev/` across restarts. `--clean` starts from an empty database.

Locally the Worker's entry is `scripts/celld-dev.ts`, not `src/index.ts`. It is maywind's Worker plus one route,
`POST /__migrate`, which needs the admin token and applies migration files once each, recording them in the same
`d1_migrations` table wrangler and celld use. It exists because `celld d1 migrations` needs a fleet bucket and
`celld dev` has none. It is never deployed.

## Deploy

What you need:

- A bucket: Amazon S3, Cloudflare R2 or another S3-compatible store, Google Cloud Storage or Azure Blob Storage.
  celld uses the standard AWS credential chain (or Google's or Azure's), see
  [celld's README](https://github.com/denoland/celld#run-it).
- Machines for the nodes, on a private network (or WireGuard or Tailscale) between them. Two or more nodes make
  writes much faster: one node waits for the bucket on every write (about 90 ms to a store in the same region), two
  wait only for each other (about 25 ms).
- A proxy for TLS in front of them.

### 1. Start the nodes

On each machine, with the bucket's credentials in the environment:

```bash
CELLD_TRUST_FORWARDED_HEADERS=true celld --bucket s3://my-maywind --listen 0.0.0.0:8080 --internal-listen 10.0.0.12:8081 --advertise 10.0.0.12:8081
```

For R2 add `--endpoint https://ACCOUNT_ID.r2.cloudflarestorage.com --region auto`. Port 8080 serves the Worker,
for the proxy only. Port 8081 is for the other nodes and celld's tools: keep it on the private network.

### 2. Deploy Maywind

From this project, on a machine with the bucket's credentials:

```bash
CELLD_BUCKET=s3://my-maywind ADMIN_TOKEN="$(openssl rand -hex 24)" pnpm run deploy:celld
```

This builds, writes `wrangler.celld.json` (gitignored, and readable only by you, because it holds the token),
deploys it to the bucket, then applies `migrations/` through a running node. Running nodes pick the new version up
in place. Keep the token: it is your admin password. Run the same command for every later update, with the same
token unless you mean to sign everyone out.

The code is deployed before the schema changes, because `celld d1 migrations` needs a node that serves a
deployment. On an update, the new code can meet the old schema for a moment. If no node was running yet, the
deploy still lands and only the migrations fail: start a node and run the command again.

### 3. Put a proxy in front

The proxy must terminate TLS, append the caller's address to `X-Forwarded-For`, set `X-Forwarded-Proto` and `Host`,
and set `X-Client-Country` itself (overwriting whatever a caller sent). nginx with the
[GeoIP2 module](https://github.com/leev/ngx_http_geoip2_module) does all of it:

```nginx
geoip2 /etc/nginx/GeoLite2-Country.mmdb {
	$country iso_code country iso_code;
}
# A second, shared line of defence for the event and sign-in limits, which celld counts per node.
limit_req_zone $binary_remote_addr zone=maywind:10m rate=50r/s;

server {
	listen 443 ssl;
	server_name maywind.example.com in.example.com;
	# ssl_certificate ... ;

	location / {
		limit_req zone=maywind burst=200 nodelay;
		proxy_pass http://maywind_nodes;
		proxy_set_header Host $host;
		proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
		proxy_set_header X-Forwarded-Proto $scheme;
		proxy_set_header X-Client-Country $country;
		# An agent question can take several model calls, none streamed: nginx's default of 60 s can cut it off.
		proxy_read_timeout 600s;
	}
}

upstream maywind_nodes {
	server 10.0.0.12:8080;
	server 10.0.0.13:8080;
}
```

Point your hostnames at the proxy. Set `INGEST_URL` in `wrangler.jsonc` to the address games should send events to
(for example `https://in.example.com`), and `DEMO_HOST` if you want a public demo, then deploy again.

Without a GeoIP database, leave the `X-Client-Country` line out; the country is then empty, as it is for players
Cloudflare can't place.

## Operate

```bash
celld diagnose --bucket s3://my-maywind
```

checks every node. To query the database:

```bash
celld d1 execute maywind --command "SELECT id, name FROM projects" wrangler.celld.json --bucket s3://my-maywind
```

### Moving from Cloudflare

Export the D1 database with `pnpm exec wrangler d1 export maywind --remote --output maywind.sql` and load it with
`celld d1 execute maywind --file maywind.sql wrangler.celld.json`, before any events arrive. The KV namespace holds
each game's key and live config; `celld kv bulk put` takes Wrangler's bulk JSON format. Then move the hostnames.
Games keep sending to the same address, so nothing changes for them. This path has not been tried end to end yet.

### Background jobs

On Cloudflare one cron trigger (`triggers` in `wrangler.jsonc`, every 5 minutes) runs Maywind's background jobs: the
status heartbeat, alerts, scheduled reports, the daily segment membership and experiment review (one game per tick) and housekeeping. celld 0.6.3 accepts `triggers`, so
`scripts/celld.ts` passes it on unchanged: `celld deploy --dry-run` takes the config with it, and the 0.6.3 binary has a
cron scheduler of its own (it refuses `triggers.crons` without a `main` to call). We have not yet seen it fire a tick on
a fleet, and `celld dev` is not known to fire one.

So until `GET /api/jobs` shows the jobs running (each one's last run and last error), and on any host without cron,
run `POST /api/jobs/run` every 5 minutes from cron or a systemd timer. Doing both is safe: a job never runs twice at
once, nor twice in one period. The call needs an API token of an owner (or of an admin with every game) that can
write. Keep the header in a file only that user can read, so the token stays out of the crontab and the process list:

```bash
printf 'Authorization: Bearer %s\n' 'mw_…your token…' > ~/.maywind-jobs && chmod 600 ~/.maywind-jobs
```

```bash
curl -fsS -X POST -H @"$HOME/.maywind-jobs" https://maywind.example.com/api/jobs/run
```

In `crontab -e`:

```
*/5 * * * * curl -fsS -X POST -H @"$HOME/.maywind-jobs" https://maywind.example.com/api/jobs/run > /dev/null
```

Or a systemd timer, `maywind-jobs.timer` with `OnCalendar=*:0/5` beside a `maywind-jobs.service` whose `ExecStart`
runs the same `curl`. Call on the 5-minute boundaries (`*/5`, or `*:0/5`), not every 5 minutes from whenever the
scheduler started: the status page counts each 5-minute slot of the clock, and a slot with no call reads as down. The reply lists what ran: `{"ran":[{"name":"segment-members","ok":true,"outcome":"…"}]}`, or
`{"ran":[]}` when nothing was due. Each call is an entry in the audit log (`jobs.run`). Send `{"job":"<name>"}` to run
one job now, due or not.

Two things follow when the jobs are driven from outside. Without a call every 5 minutes the status heartbeat stops, and
the status page (if you made it public) reads the components as down, as it should. And celld has no Email Service, so
there is no `EMAIL` binding: alerts and reports go to Slack, Discord or webhooks only (see the egress row above for what
those calls can reach).

### The agent

celld has no Workers AI, so the agent runs on an OpenAI-compatible provider: OpenAI, OpenRouter, a model you run (Ollama,
vLLM) or Workers AI's own REST API. Set it in the deploy's environment; celld has no secret store, so the key goes in
vars beside the admin token:

```bash
CELLD_BUCKET=s3://my-maywind ADMIN_TOKEN=… AI_BASE_URL=https://api.openai.com/v1 AI_API_KEY=… AI_MODEL=… pnpm run deploy:celld
```

`AI_BASE_URL` is the API's base, the part before `/chat/completions`; `AI_MODEL` one of its models that calls tools. A
model on your own network is allowed (`http://10.0.0.5:11434/v1`), because only you set the address: if you block the
nodes' outbound traffic to private ranges (the egress row above), let that one host through. A question can take up to
6 model calls of up to 90 seconds each, so give the proxy a long read timeout (`proxy_read_timeout` above). Locally,
put the three in `.dev.vars` for `pnpm run dev:celld`. The rest is in [doc/agent.md](agent.md#another-provider).

### Bucket export

The daily export (Settings > Data) works on celld through its S3-compatible target: any S3, R2 (S3 API), Google
Cloud Storage (XML API with HMAC keys) or MinIO bucket on a public https address. celld has no secret store, so set
the key in the environment of the deploy, and `scripts/celld.ts` puts it in vars beside the admin token:

```bash
CELLD_BUCKET=s3://my-maywind ADMIN_TOKEN=… EXPORT_S3_KEY_ID=… EXPORT_S3_SECRET=… pnpm run deploy:celld
```

The R2 binding target (`EXPORTS`) ships commented out in `wrangler.jsonc`. celld 0.6.3 does accept `r2_buckets`, but
serves such a binding out of its own fleet bucket (under `r2/<bucket name>/`), and `celld dev` has no bucket, so every
call fails there. Use the S3 target on celld.

## What is tested

- Unit: the fallback limiter and the caller's address (`test/unit/limit.test.ts`), the country header
  (`test/unit/ingest.test.ts`), the generated config and the deploy steps with a fake `celld`
  (`test/unit/celld.test.ts`), and the local entry with its migrations (`test/unit/celld-dev.test.ts`).
- End to end: `test/e2e/celld.test.ts` runs the built project on a real `celld dev` node: the admin app and its
  headers, sign-in limits without the binding, events into D1 with the proxy's country, remote config out. It skips
  when celld is not installed. In CI, pull requests install celld 0.6.3 (pinned by SHA-256, its build attestation
  checked) and there the test must run; pushes to `main` skip it.
- Not tested: the agent on a real provider from a celld node (the provider is a fake in the unit tests), a deploy to a real bucket and a fleet of nodes (the config passes `celld deploy --dry-run`), the
  `Secure` cookie behind a proxy (`celld dev` ignores `CELLD_TRUST_FORWARDED_HEADERS`), limits across several nodes,
  a cron tick fired by celld, and the move from Cloudflare.
