---

title: Cookie policy
description: The Maywind website sets no cookies. A Maywind admin sets two essential cookies when a member signs in. Draft, not yet reviewed by a lawyer.
section: Legal
order: 3
---

This policy is a draft. It has not been reviewed by a lawyer and is not legal advice.

## The website

maywind.app sets no cookies. It doesn't use local storage for tracking either: the one thing it stores in your browser is
your choice of light or dark theme, and only when you pick one. It runs no analytics and loads nothing from other sites,
so there is nothing to accept or decline.

## The admin

A Maywind admin, whether you run it or it is hosted, sets two cookies, and only when a member signs in:

| Cookie              | Purpose                                                                                     | Kind      | Lifetime | Flags                                             |
| ------------------- | ------------------------------------------------------------------------------------------- | --------- | -------- | ------------------------------------------------- |
| `__Host-mw_session` | Keeps a member signed in                                                                    | Essential | 30 days  | Secure, HttpOnly, SameSite=Strict, this host only |
| `__Host-mw_known`   | Lets a member sign in from this browser while strangers are trying passwords at their email | Essential | 1 year   | Secure, HttpOnly, SameSite=Strict, this host only |

Each holds a signed value, not a password or an email address. The first is the session, and the second signs nobody in
and stays after signing out. Changing a member's role or password ends their sessions. Signing out and
changing `ADMIN_TOKEN` also end them.

An essential cookie needs no consent under most rules, because the service can't work without it. The admin sets no
advertising, analytics or tracking cookies.

## Games

The SDK does not use cookies. In a browser it keeps its queue, install id, cached config and opt-out in `localStorage`.
That is your game's choice to disclose in its own notice.

## Contact

[{{fact:contact_general}}](mailto:{{fact:contact_general}})
