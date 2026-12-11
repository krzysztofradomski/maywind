---

title: Quickstart
description: Deploy Maywind to your Cloudflare account, add a game and send its first event in about ten minutes.
section: Getting started
order: 1
---

By the end of this page you will have Maywind running in your own Cloudflare account, one game added, and its first
event on the screen.

## 1. Deploy

Press the [Deploy to Cloudflare](https://deploy.workers.cloudflare.com/?url=https://github.com/krzysztofradomski/maywind)
button. Cloudflare copies the code to your GitHub account, creates the database (D1) and the key store (KV), and asks
for one secret: `ADMIN_TOKEN`. That is your admin password. Make it long and random, for example the output of
`openssl rand -hex 24`.

To deploy by hand with Wrangler, see [Deploy to Cloudflare](/docs/self-hosting/deploy/).

## 2. Sign in

Open the Worker's address and sign in with the admin token. Check that sign-in works: it takes about 10 ms of CPU, and
the Workers Free plan allows 10 ms per request.

You can add other people later, with a role each. See [Members and roles](/docs/members/).

## 3. Add a game

On the Games page, type a name under **Add a game** and press **Add game**. You get a key (it starts with `pk_`) and
the code to paste into your game. The key is public: it ships inside the game. If someone misuses it, you can
[give the game a new one](/docs/game-keys/).

You can also load the demo game first, "Paper Kites", to see every screen with data in it. It is a made-up game with
90 days of installs, purchases, errors and an A/B test. It is kept apart from your real games, and you can delete it.

## 4. Put the SDK in your game

Download [`maywind.js`]({{fact:repository}}/releases/latest/download/maywind.js) from the newest [SDK release]({{fact:repository}}/releases/latest) (it has no dependencies and
is about 6 KB compressed; the game's **Setup** page has it too). Then paste the snippet the **Setup** page shows:

```ts
import * as maywind from "./maywind.js";

maywind.init({
	key: "pk_...", // the game's key, from the Setup page
	version: "1.0.0", // your game's version
	endpoint: "https://your-maywind.example", // where you deployed Maywind
});
```

For Rust, Swift, Godot, C and C++, see [Choosing an SDK](/docs/choosing-an-sdk/).

Choose the event address once. Every build you ship sends to it, so it is permanent. Keep `analytics`, `telemetry` and
`track` out of the hostname, because ad blockers drop requests that contain them.

## 5. Send the first event

Run the game and report something:

```ts
maywind.progress("level-1", "start");
maywind.progress("level-1", "complete", 1200);
maywind.design("shop:open");
```

`init` starts a session by itself, so a session event is already on its way. Events are sent every 10 seconds and when
the page is hidden.

## 6. See it arrive

On the Setup page, open the **Health** card. It shows a checklist of what has arrived and when, the SDK and its version,
and an event inspector with the latest events as they came in. While the card is open it refreshes every 5 seconds.
If a batch was refused, it says why and how to fix it.

Then open the **Live** page of the game to watch events as they arrive.

## Next

- [Plan your events](/docs/plan-events/): what to report, and how to name it.
- [Analysis](/docs/analysis/): what the Overview and the dashboards show.
- [Remote config](/docs/live-ops/config/): change a number without a new build.
- [Event reference](/docs/events/): every event type, status and limit.
