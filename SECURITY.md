# Security Policy

## Supported versions

Security fixes are applied to the [latest release](https://github.com/erikmelon/Bulkfetch/releases/latest).

| Version | Supported |
| ------- | --------- |
| Latest release | Yes |
| Older releases | No |

## Reporting a vulnerability

**Please do not report security vulnerabilities through public GitHub issues, discussions, or pull requests.**

Instead, report vulnerabilities privately using [GitHub Private Vulnerability Reporting](https://github.com/erikmelon/Bulkfetch/security/advisories/new) for this repository. If that option is unavailable, contact the repository owner privately via GitHub before sharing any details publicly.

When reporting a vulnerability, please include:

- A clear description of the issue and its impact.
- The Bulkfetch version and Chrome version affected.
- Minimal, privacy-safe reproduction details using synthetic/local examples rather than real personal accounts or credentials.

## Responsible disclosure rules

- **Never publish steps for exploiting an unfixed vulnerability** in public issues, pull requests, commit messages, or documentation.
- Once a fix is ready, public notes and changelog entries should describe the fix and the protection added rather than exploit recipes.

## Security boundaries

Bulkfetch is designed around the following user promises:

- No accounts, analytics, tracking, or remote code.
- Collect mode runs only while the side panel is open and only responds to the user's own trusted Alt+click.
- By default, public web pages cannot use the extension to fetch or redirect to addresses on the user's computer or private network. The opt-in **Local proxy fallback** setting skips Chrome's public-network check for people behind a local proxy; those requests carry no cookies and don't follow redirects.
- Saved files are verified by their first bytes before writing, and signed links are never modified.
