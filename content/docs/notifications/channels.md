---

title: Channels and email setup
description: Set up email, Slack, Discord and signed webhook channels, check a webhook's signature, and turn on Cloudflare Email Service.
section: Notifications
order: 1
---

A **channel** is a place alerts and reports go. Members with access to every game add, test and delete them under
**Settings**. A deployment has up to 20. Each channel keeps its last success and, after a failure, the error with what to
do about it. One failing never stops the others getting the message.

## Kinds

| Kind      | Target                                                                                                                           |
| --------- | -------------------------------------------------------------------------------------------------------------------------------- |
| `email`   | Up to 20 addresses separated by commas, each a plain `name@host` (no display names). Needs [Email Service](#email-service-setup) |
| `slack`   | An incoming webhook address, `https://hooks.slack.com/services/…`                                                                |
| `discord` | A webhook address, `https://discord.com/api/webhooks/…`                                                                          |
| `webhook` | Any public `https` address that takes a JSON POST, on port 443 or 8443                                                           |

## Address rules

- A target is at most 2000 characters.
- Web addresses must be `https`, with no user name or password in them. They are checked again before every call.
- A `webhook` may not point to a local, private or reserved host: a name with no dot, `localhost`, `.local`, `.internal`,
  `.lan`, or a private, loopback or link-local IP address. Maywind does not post into the network it runs in.
- A call follows no redirect (a 3xx counts as a failure) and gives up after 10 seconds.
- Slack and Discord addresses are credentials. The API lists only a web address's origin and never writes one into an error.
- Text that came from games, such as error messages and event names, is escaped for the channel's markup.

Channel names are labels shared across the deployment. Anyone who sets up an alert or a report sees every channel's name and
kind, but never its target or secret. Name channels for what they are, not with anything private.

## Signed webhooks

A webhook channel gets a secret when it is made, shown once in the reply. Each POST carries the message as JSON with these
fields: `subject`, `text`, `url`, `event`, `game`, `data`, and `html` for reports. `event` is one of `alert.firing`,
`alert.reminder`, `alert.resolved`, `experiment.needs_attention`, `report.sent` or `test`.

Three headers come with it:

- `x-maywind-event`
- `x-maywind-timestamp`: unix seconds
- `x-maywind-signature`: `sha256=` and the hex HMAC-SHA256 of `<timestamp>.<body>`, keyed with the secret

Check the signature over the exact bytes you received, before parsing them. Refuse a timestamp more than 5 minutes from your
clock, so a captured request cannot be sent to you again later.

```ts
import { createHmac, timingSafeEqual } from "node:crypto";

/** True when `signature` (the x-maywind-signature header) matches `timestamp` (x-maywind-timestamp) and `rawBody`,
 *  the request body exactly as received, and the timestamp is within 5 minutes of now. */
export function verify(secret: string, rawBody: string, timestamp: string | null, signature: string | null): boolean {
	if (!timestamp || !/^\d+$/.test(timestamp) || Math.abs(Date.now() / 1000 - Number(timestamp)) > 300) return false;
	const mac = createHmac("sha256", secret).update(`${timestamp}.${rawBody}`).digest("hex");
	const expected = Buffer.from(`sha256=${mac}`);
	const given = Buffer.from(signature ?? "");
	return given.length === expected.length && timingSafeEqual(given, expected);
}
```

Slack and Discord channels are not signed. Their secret address is the credential.

## Email Service setup

Email goes out through [Cloudflare Email Service](https://developers.cloudflare.com/email-service/). The Worker's `EMAIL`
binding ships commented out in `wrangler.jsonc`, because whether a deploy with it succeeds on an account that has not
onboarded Email Service is still to be checked. So a new deployment has no email: Slack, Discord and webhooks work, and an
email channel cannot be made. To turn it on:

1. In the Cloudflare dashboard, open Email Service and onboard the domain mail will come from.
2. In `wrangler.jsonc`, uncomment this line, which sits above `triggers`:

   ```jsonc
   "send_email": [{ "name": "EMAIL" }],
   ```

   For the hosted environment, uncomment the same line under `env.hosted`. Bindings are not inherited.

3. Deploy again: `pnpm run deploy`.
4. Under **Settings → Email**, set **From** to an address on that domain, and press the test send. On a custom domain,
   Settings suggests `maywind@<your domain>`.

Every email, whether from an alert, a report or a test, goes from that From address.

### When Email Service refuses a send

The channel shows the error code with the fix.

| Code                          | Fix                                                                                                                                                         |
| ----------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `E_SENDER_NOT_VERIFIED`       | Onboard the From address's domain in Email Service, or set From to an address on a domain you have                                                          |
| `E_RECIPIENT_PLAN_RESTRICTED` | On the Workers Free plan, Email Service sends only to verified recipients: verify each address under Email → Destination addresses, or move to Workers Paid |
| `E_RECIPIENT_NOT_ALLOWED`     | The binding restricts recipients: remove `allowed_destination_addresses` from it, or add the address                                                        |

Other errors are shown with Email Service's own message. celld has no Email Service, so there use Slack, Discord or a webhook.
