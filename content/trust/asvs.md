---

title: ASVS self-assessment
description: How Maywind measures up to OWASP ASVS 5.0 Level 1, requirement by requirement, gaps included. A self-assessment, not a certificate or an audit.
section: Trust
order: 7
---

This is a **self-assessment** against Level 1 of the [OWASP Application Security Verification Standard](https://owasp.org/www-project-application-security-verification-standard/)
5.0.0. Nobody outside the project checked it, and OWASP certifies nothing. It was done with an AI assistant reading the
code and testing the public addresses.

| Result        | Requirements |
| ------------- | ------------ |
| Met           | 52           |
| Partly        | 5            |
| Not met       | 0            |
| Doesn't apply | 13           |
| **Total**     | **70**       |

- **Date:** 2026-12-19, at commit `a4d3f54`.
- **Covered:** the Worker, its API and the admin app, plus how maywind.app and demo.maywind.app are served.
- **Not covered:** Levels 2 and 3, the SDKs inside your game, and your own deployment's settings.

With [Cloudflare Access](/docs/self-hosting/cloudflare-access/) in front, Maywind's own passwords are off and your identity
provider's rules apply in place of the password requirements.

## Every requirement

The descriptions are shortened. The [full text](https://github.com/OWASP/ASVS/tree/v5.0.0_release/5.0/en) is OWASP's, under
CC BY-SA 4.0.

| ASVS   | Requirement                                      | Result        | Why                                                                                                                                                                                         |
| ------ | ------------------------------------------------ | ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1.2.1  | Output is encoded for where it appears           | Met           | The admin renders text through Preact, which escapes it. Emails escape HTML, and Slack and Discord messages escape their markup                                                             |
| 1.2.2  | URLs are built safely                            | Met           | The agent's answers may only link to the game's own admin pages; webhooks must be `https`                                                                                                   |
| 1.2.3  | JavaScript and JSON are built safely             | Met           | JSON is always serialised, never put together as text                                                                                                                                       |
| 1.2.4  | Database queries are parameterised               | Met           | Values are bound. Table and column names come from lists in the code                                                                                                                        |
| 1.2.5  | No command injection                             | Doesn't apply | A Worker can't run system commands                                                                                                                                                          |
| 1.3.1  | Rich-text HTML is sanitised                      | Doesn't apply | There is no HTML input                                                                                                                                                                      |
| 1.3.2  | No `eval` or similar                             | Met           | None in the code, and the admin's content policy blocks it                                                                                                                                  |
| 1.5.1  | XML parsers are locked down                      | Doesn't apply | No XML parser: two replies are read with fixed patterns                                                                                                                                     |
| 2.1.1  | Input rules are documented                       | Met           | [Event fields](/docs/event-fields/) and the API reference                                                                                                                                   |
| 2.2.1  | Input is checked against expected values         | Met           | Events, config, segments and settings are checked against patterns and limits                                                                                                               |
| 2.2.2  | Checks run on the server                         | Met           | The Worker repeats every check the SDK or the admin makes                                                                                                                                   |
| 2.3.1  | Steps can't be skipped                           | Met           | Invite and reset links work once, and the password changes in the same transaction                                                                                                          |
| 3.2.1  | Browsers can't misread a reply                   | Met           | `nosniff` on every reply; API replies refuse to load on another origin                                                                                                                      |
| 3.2.2  | Text is shown as text                            | Met           | The admin never inserts raw HTML                                                                                                                                                            |
| 3.3.1  | Cookies are `Secure` with a safe prefix          | Met           | `__Host-mw_session`                                                                                                                                                                         |
| 3.4.1  | HSTS for at least a year                         | Met           | On every reply, for one year                                                                                                                                                                |
| 3.4.2  | Cross-origin access is limited                   | Met           | Any origin may call only the endpoints games use, which hold no private data. The admin API allows none                                                                                     |
| 3.5.1  | Forged cross-site requests are refused           | Met           | Changes must come from the admin's own address: the Worker checks `Origin` and `Sec-Fetch-Site`, and the session cookie is `SameSite=Strict`                                                |
| 3.5.2  | Preflight can't be bypassed                      | Doesn't apply | The admin API doesn't rely on preflight; see 3.5.1                                                                                                                                          |
| 3.5.3  | Changes never happen on `GET`                    | Met           | Every change is a `POST`, `PUT`, `PATCH` or `DELETE`                                                                                                                                        |
| 4.1.1  | Replies name their type and charset              | Met           | Pages, scripts, styles and text files name UTF-8 in the header. JSON is always UTF-8 and needs no charset                                                                                   |
| 4.4.1  | WebSockets are encrypted                         | Doesn't apply | There are none                                                                                                                                                                              |
| 5.2.1  | Uploaded files have a size limit                 | Doesn't apply | There are no file uploads                                                                                                                                                                   |
| 5.2.2  | Uploaded files are checked                       | Doesn't apply | There are no file uploads                                                                                                                                                                   |
| 5.3.1  | Uploaded files never run                         | Doesn't apply | There are no file uploads                                                                                                                                                                   |
| 5.3.2  | File paths don't come from users                 | Met           | Export file names are generated; the folder prefix an owner sets is checked against a pattern                                                                                               |
| 6.1.1  | Sign-in limits are documented, with no lock-outs | Partly        | [Settings](/docs/self-hosting/settings/) and [security](/security/) document them. Strangers can't hold up a member in a browser they have signed in from before, but they can in a new one |
| 6.2.1  | Passwords have at least 8 characters             | Met           | At least 12                                                                                                                                                                                 |
| 6.2.2  | Members can change their password                | Met           | On the admin's Password page                                                                                                                                                                |
| 6.2.3  | Changing it needs the current password           | Met           | It asks for both, and limits wrong tries                                                                                                                                                    |
| 6.2.4  | Common passwords are refused                     | Met           | The 5,000 most common ones of 12 or more characters are refused                                                                                                                             |
| 6.2.5  | Any characters are allowed                       | Met           | No composition rules                                                                                                                                                                        |
| 6.2.6  | Password fields are masked                       | Met           | All of them                                                                                                                                                                                 |
| 6.2.7  | Paste and password managers work                 | Met           | Fields carry the standard autofill hints                                                                                                                                                    |
| 6.2.8  | The password is checked as typed                 | Partly        | Never cut or re-cased, but accents are put in one Unicode form, so the same password works on every keyboard                                                                                |
| 6.3.1  | Password guessing is limited                     | Met           | 10 tries a minute per address and 30 per email. A browser the member has signed in from before has 30 of its own                                                                            |
| 6.3.2  | No default accounts                              | Met           | None. The admin token is one you choose                                                                                                                                                     |
| 6.4.1  | First-time links are random and expire           | Met           | 24 random bytes, used once, 7 days for an invite and 1 day for a reset                                                                                                                      |
| 6.4.2  | No password hints or secret questions            | Met           | None                                                                                                                                                                                        |
| 7.2.1  | Sessions are checked on the server               | Met           | On every request                                                                                                                                                                            |
| 7.2.2  | Sessions use generated tokens                    | Met           | Each is signed when you sign in                                                                                                                                                             |
| 7.2.3  | Session tokens can't be guessed                  | Met           | Signed with HMAC-SHA-256. The signature is only as strong as the admin token you choose                                                                                                     |
| 7.2.4  | Signing in starts a new session and ends the old | Partly        | A new one starts, but an earlier one lasts until you sign out or it is 30 days old                                                                                                          |
| 7.4.1  | Signing out ends the session                     | Met           | On the server, on every device                                                                                                                                                              |
| 7.4.2  | Disabling a member ends their sessions           | Met           | At once                                                                                                                                                                                     |
| 8.1.1  | Access rules are documented                      | Met           | [Members](/docs/members/) and the API reference                                                                                                                                             |
| 8.2.1  | Functions need the right role                    | Met           | Every admin route names the permission it needs, and tests cover each one                                                                                                                   |
| 8.2.2  | Data is limited to those allowed                 | Met           | Access is checked per game, and queries are limited to that game                                                                                                                            |
| 8.3.1  | Access is enforced on the server                 | Met           | The admin only hides what the Worker would refuse                                                                                                                                           |
| 9.1.1  | Signed tokens are verified first                 | Met           | Session cookies and Cloudflare Access tokens                                                                                                                                                |
| 9.1.2  | Only listed algorithms are accepted              | Met           | HMAC-SHA-256 for sessions and RS256 for Access                                                                                                                                              |
| 9.1.3  | Keys come from a trusted place                   | Met           | Access keys come only from the team domain in the settings                                                                                                                                  |
| 9.2.1  | Expired tokens are refused                       | Met           | Both kinds                                                                                                                                                                                  |
| 10.4.1 | OAuth server: redirect addresses                 | Doesn't apply | Maywind isn't an OAuth server                                                                                                                                                               |
| 10.4.2 | OAuth server: codes work once                    | Doesn't apply | Maywind isn't an OAuth server                                                                                                                                                               |
| 10.4.3 | OAuth server: codes are short-lived              | Doesn't apply | Maywind isn't an OAuth server                                                                                                                                                               |
| 10.4.4 | OAuth server: allowed grants                     | Doesn't apply | Maywind isn't an OAuth server                                                                                                                                                               |
| 10.4.5 | OAuth server: refresh tokens                     | Doesn't apply | Maywind isn't an OAuth server                                                                                                                                                               |
| 11.3.1 | No weak encryption modes                         | Met           | None used                                                                                                                                                                                   |
| 11.3.2 | Approved ciphers only                            | Met           | AES-GCM                                                                                                                                                                                     |
| 11.4.1 | Approved hash functions only                     | Met           | SHA-256 wherever security depends on it                                                                                                                                                     |
| 12.1.1 | Only TLS 1.2 and 1.3                             | Met           | Our addresses accept only TLS 1.2 and 1.3. Cloudflare sets this per domain: on yours, set the minimum TLS version to 1.2                                                                    |
| 12.2.1 | HTTPS everywhere                                 | Met           | Our addresses redirect to it. On yours, turn on Always Use HTTPS in Cloudflare                                                                                                              |
| 12.2.2 | Certificates are publicly trusted                | Met           | Cloudflare issues them                                                                                                                                                                      |
| 13.4.1 | No source control files are served               | Met           | Only the built files are deployed                                                                                                                                                           |
| 14.2.1 | No secrets in addresses                          | Partly        | Session and API tokens travel in headers, and links carry theirs after the `#`. But accepting an invite sends its one-time token in the request path                                        |
| 14.3.1 | Signing out clears the browser                   | Partly        | Yes, if the server answers. If it can't be reached, the agent's chat history stays until the tab closes                                                                                     |
| 15.1.1 | Deadlines for fixing vulnerable dependencies     | Met           | [Security](/security/) says how soon: 7 days for critical and high, 30 for the rest                                                                                                         |
| 15.2.1 | Dependencies are within those deadlines          | Met           | No known vulnerability was open on the date above                                                                                                                                           |
| 15.3.1 | Replies hold only needed fields                  | Met           | Queries name their columns; password hashes are never returned                                                                                                                              |

Found something we got wrong? See [responsible disclosure](/trust/responsible-disclosure/).
