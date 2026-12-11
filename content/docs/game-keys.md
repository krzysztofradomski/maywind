---

title: Game keys
description: What a game's public key can and can't do, and how to give a game a new key without losing players or their opt-out.
section: Getting started
order: 4
---

## What the key does

A game's key starts with `pk_` and says which game an event belongs to. It is public, because it ships inside the game.
Anyone who copies it can:

- send made-up events to that game, purchases included
- read the game's live remote config

It can't read your charts or events, and it can't reach another game. [Rate limits](/docs/self-hosting/limits/) hold back
a single sender.

So treat what clients send as a good picture of your players, not as proof. Don't give out rewards or rank players by it.

## Give a game a new key

Do this when someone keeps sending fake events with the key.

1. On the game's **Setup** page, under **Game key**, press **Make a new key**. The old key keeps working, and both fill
   the same game.
2. Ship a build with the new key, and list the old one as a previous key.
3. Wait until few players are left on older versions. The Audience dashboard shows versions.
4. Press **Turn off the old key**. Within about 5 minutes, builds that use it are refused: their events are lost and they
   get no remote config. This can't be undone.

A game has one old key at a time. Turn it off before making another.

## List the old key in the new build

| SDK        | How                                                 |
| ---------- | --------------------------------------------------- |
| TypeScript | `previousKeys: ["pk_old"]` in `init`                |
| Swift      | `previousKeys: ["pk_old"]` in `start`               |
| Rust       | `options.previous_keys = vec!["pk_old".into()]`     |
| Godot      | `previous_keys = ["pk_old"]` in `start`             |
| C++        | `maywind::add_previous_key("pk_old")` before `init` |
| C          | `maywind_add_previous_key("pk_old")` before init    |

The native SDKs keep a player's install id and opt-out in a folder named after the key. Without the old key, those players
count as new installs **and their opt-out is forgotten**. On the web only unsent events and the cached config are kept per
key.

List it in the first build with the new key, and keep it in later builds, because players skip updates. After a second
change, list both, newest first. It isn't needed if your game chooses its own data folder.

## What a new key doesn't do

- It doesn't remove fake events already stored.
- It doesn't keep anyone out for good: the new key can be copied from the new build.
