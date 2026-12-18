---

title: Certifications
description: Maywind holds no ISO 27001, SOC 2 or kidSAFE certificate. This page says what that means, and lists its automated scores and Cloudflare's resources.
section: Trust
order: 3
---

**Maywind holds no certification.** It has no ISO 27001 certificate, no SOC 2 report and no kidSAFE seal, and it has
had no independent penetration test.

If your studio or publisher needs one of those from a vendor, Maywind can't provide it today.

## What a self-hosted deployment inherits

A self-hosted Maywind runs in your own Cloudflare account. The infrastructure, meaning the Worker, D1 and KV, is
Cloudflare's, and its certifications and reports are Cloudflare's to give. Read
[Cloudflare's compliance resources](https://www.cloudflare.com/trust-hub/compliance-resources/) and the reports in your
Cloudflare dashboard for what applies.

What Cloudflare certifies about its platform does not extend to Maywind's code. Your deployment's security also depends on
your own controls: who has your Cloudflare account, how you choose and keep the admin password and API tokens, and how
you invite members.

## Automated scores

Two public tools have scanned Maywind. They are programs, not auditors, and neither score is a certificate. Neither covers
your own deployment or your game. Each link shows the latest result, which may differ from the one here.

| Tool                                                                                                 | What it looks at                                  | Result        | Date       |
| ---------------------------------------------------------------------------------------------------- | ------------------------------------------------- | ------------- | ---------- |
| [Mozilla HTTP Observatory](https://developer.mozilla.org/en-US/observatory/analyze?host=maywind.app) | The security headers of this website, maywind.app | A+ (120)      | 2026-12-18 |
| [OpenSSF Scorecard](https://scorecard.dev/viewer/?uri=github.com/krzysztofradomski/maywind)          | How the GitHub repository is kept                 | 6.3 out of 10 | 2026-12-18 |

Scorecard gives nothing yet for code review, because one person maintains Maywind, for the repository's age, because it is
under 90 days old, or for signed releases and fuzzing, which Maywind doesn't have.

## What Maywind does offer

An [ASVS self-assessment](/trust/asvs/) against OWASP's Level 1, gaps included, and a plain description of what it does, with
no audit behind either: [security](/security/), [GDPR](/trust/gdpr/) and
[COPPA](/trust/coppa/). The source is available, so you can read it.

If a certificate would change your decision, tell us in [GitHub Discussions]({{fact:contact_questions}}).
