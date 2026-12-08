---

title: Data retention
description: How long Maywind keeps events, installs, audit entries and other data by default, and the controls to keep less, export or erase.
section: Trust
order: 5
---

When you self-host, you set how long data stays. These are Maywind's defaults and controls.

## Game data

| Data                          | How long                             | Control                                                               |
| ----------------------------- | ------------------------------------ | --------------------------------------------------------------------- |
| Events                        | Until you delete them. Default: kept | Per game, 7 to 3,650 days, or forever. A daily job deletes older days |
| Installs (the first-seen log) | Kept, even when events are pruned    | Erase one install, or delete the game                                 |
| One install's data            | Until erased                         | Erase an install on the game's Setup page                             |
| A game                        | Until deleted                        | Deleting a game deletes its data. Its audit history stays             |
| Exported files                | Yours                                | They sit in your own bucket                                           |

Export a day to your bucket first if you want to keep it. The export runs the day after, long before any retention period.

## Deployment data

| Data                      | How long                                                                                                      |
| ------------------------- | ------------------------------------------------------------------------------------------------------------- |
| Audit log                 | 400 days                                                                                                      |
| Integration health counts | 90 days                                                                                                       |
| Status page days          | 91 days                                                                                                       |
| Invite links              | 7 days, one use                                                                                               |
| Password reset links      | 1 day, one use                                                                                                |
| Sessions                  | 30 days                                                                                                       |
| Share links               | Deleted by the daily job 30 days after they expire or are revoked                                             |
| Invites                   | Deleted by the daily job once used or expired                                                                 |
| API tokens                | Deleted by the daily job once expired. A revoked token is kept, and refused, so the token list still shows it |
| Agent conversations       | Not kept by the server. The browser tab keeps them for the session                                            |
| Agent usage counts        | By day, as message and token totals                                                                           |

## Controls

- Set a game's retention on its Setup page, or with `PATCH /api/games/<game>` and `retention_days`.
- Erase an install with `POST /api/games/<game>/installs/<install>/erase`. It can't be undone.
- Download events as CSV or NDJSON, or export them daily to a bucket.

For player requests, see [GDPR](/trust/gdpr/).
