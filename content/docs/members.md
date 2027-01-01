---

title: Members and roles
description: Invite people to the admin, give each a role and a list of games, and know what viewers, editors, admins and owners can do.
section: Getting started
order: 3
---

Members are the people who use the admin. Invite them from **Team**. Each member has a role, and access to all games or
to a list of selected games (up to 200 existing game ids).

## Roles

- **Viewer.** Reads metrics, dashboards, live events, remote config and experiment results. Cannot change them.
- **Editor.** Reads everything a viewer can, downloads raw events and opens one [player's events](/docs/analysis/players/), saves and deletes custom dashboards, publishes remote config, and saves and deletes experiments.
- **Admin.** Does everything an editor can, renames and deletes games, and manages members within their own access. Can add games only with access to all games.
- **Owner.** Does everything an admin can, across all games, whatever the selected games list says. Can give any role, including owner.

Access is contained: a member can only give or change access they have. An admin cannot change a member whose role is
higher or whose games extend beyond theirs. A member cannot change their own role or games.

The admin token (`ADMIN_TOKEN`) is the break-glass owner. It can recover access and manage every game and member. A
deployment with no members works with the admin token alone.

## Invites and reset links

An invite or reset link is shown once. Copy it and send it to the member.

- An invite lasts 7 days, and a reset link lasts 1 day.
- The member follows it to set a password of at least 12 characters. Very common passwords are refused.
- Each link works once. A new link replaces older unused links of the same kind for that member.
- Any change to a member ends their sessions and their unused links, and the unused links they issued.
- A link also stops working if the member who issued it can no longer manage that member.

## Changing your password

Open **Password** at the bottom of the sidebar, and give your current password and a new one. You stay signed in there and
are signed out everywhere else. Any unused reset link stops working. If you don't know your current password, ask someone who
manages the team for a reset link. There is no Password page with Cloudflare Access or the admin token.

## The admin token

Changing `ADMIN_TOKEN` signs every member out, because sessions are signed with it. API tokens made by members keep
working. Tokens made with the admin token survive the change too, so after a leak, revoke the tokens that have no member
on the Tokens page.

Links issued with the admin token are not rechecked later. To rotate one, issue a new link.

## The audit log

The audit log records every successful change through the admin or the API: who did it, what, when, to which game. It
never records passwords, tokens or their hashes.

Owners and the admin token can read all of it. An admin with all games can too. An admin limited to some games sees only
those games' entries. Editors and viewers cannot read it. Deleting a game keeps its history.

See [Authentication and tokens](/docs/api-authentication/) for API tokens.
