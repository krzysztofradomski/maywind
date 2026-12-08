---

title: Support
description: How to get help with Maywind. GitHub issues for bugs, Discussions for questions, email for private matters, and a private advisory for security.
section: Support
order: 1
---

Maywind is run and supported by its maintainer, {{fact:maintainer}}. How fast it answers: {{fact:support_response}}

## Where to ask

| You want to                                                            | Go to                                                       |
| ---------------------------------------------------------------------- | ----------------------------------------------------------- |
| Report a bug                                                           | [GitHub issues]({{fact:contact_bugs}})                      |
| Ask how to do something, or suggest an idea                            | [GitHub Discussions]({{fact:contact_questions}})            |
| Raise something private (a billing or legal matter, a privacy request) | [{{fact:contact_general}}](mailto:{{fact:contact_general}}) |
| Report a security problem                                              | [A private security advisory]({{fact:contact_security}})    |

Please don't post a security problem in a public issue or a Discussion. Use the private advisory, as described in
[responsible disclosure](/trust/responsible-disclosure/).

## Help yourself first

- The [docs](/docs/) and the [FAQ](/faq/).
- The [glossary](/docs/glossary/), if a word in the admin is new.
- [`llms.txt`](/llms.txt) and [`llms-full.txt`](/llms-full.txt): the docs in a form an AI assistant can read. Every page
  also has a Markdown copy at its address with `.md` on the end.
- The agent in your admin (Cmd+J or Ctrl+J) for questions about your own numbers.
- The Health card on a game's Setup page, for events that don't arrive.
- The [status page docs](/docs/self-hosting/#status-page): each deployment can publish its own.

## What to put in a bug report

- What you did, what you expected and what happened. Add the exact text of any error.
- Where you run Maywind: Cloudflare or celld, and the commit or release.
- Which SDK and version sent the events. The Health card shows it.
- A screenshot, if the problem is something you see in the admin.

Please leave out admin tokens, API tokens (they start with `mw_`), share links, webhook addresses and other secrets, and
anything about a real player.

## Response times

{{fact:support_response}}

For hosted plans: {{fact:hosted_plans}}.
