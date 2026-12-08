---

title: COPPA and games for children
description: How Maywind's design helps a game aimed at children, and what stays your duty as the developer. Maywind holds no kidSAFE or other certification.
section: Trust
order: 2
---

COPPA is a US law about collecting personal information from children under 13. This page describes what Maywind does
and doesn't do. It is not legal advice, and Maywind holds no COPPA certification, kidSAFE seal or approval.

## How the design helps

- The SDK collects no personal information by design: no name, email, IP address, user agent or device id. An install
  is a random id.
- Maywind has no advertising features that target people. It records ad events your game reports, such as an ad being
  shown, and it doesn't send them to an ad network or build a profile.
- Players can opt out from inside the game, and you can erase an install's data on request.
- No third-party scripts run on maywind.app, and the website sets no cookies.

## What stays your duty

- Whether your game is directed to children, and what the law then asks of you.
- Parental consent and notices, where they are needed.
- What your other tools collect, such as ad networks, stores, crash reporters and your own login.
- Keeping personal information out of event fields, event names and error text. Maywind removes some paths and URLs from
  errors, and it can't recognise a name or an email.
- The privacy answers you give to app stores.

## What to do in a game for children

Send only the events you need. Don't send names, chat text or free text from a player. Consider a short retention
period for the game. Show the opt-out where a parent can find it.

More: [GDPR](/trust/gdpr/), [certifications](/trust/certifications/) and [security](/security/).
