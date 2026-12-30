# Contributing to Bulkfetch

Thank you for your interest in contributing to Bulkfetch. This repository is public, and the rules below apply to both human and AI-assisted contributions.

## Before you start

- **Bug fixes and simplifications** are welcome as pull requests.
- **New features** should be proposed in an issue first so the maintainer can review the design before work begins. Explain who the change helps, what it costs in code and permissions, and what could break.
- **Out of scope:** scraping whole sites, opening tabs automatically, converting file formats, accessing private or login-restricted content the user cannot already see, and bypassing paywalls or copy protection.
- **Settled design choices:**
  - Plain HTML, CSS, and JavaScript with no build step or framework.
  - Side panel UI (not a popup).
  - Minimum Chrome version is **116** (do not use newer APIs without a fallback).
  - File types come from the file's first bytes, never from the URL or `Content-Type` header alone.
  - Signed links are never modified.
  - `extension/vendor/mediabunny` stays unmodified.
  - No source menu and no theme setting: the source follows what the user does, and the theme follows the system.
  - **Local proxy fallback** is off by default. When a security fix would break the extension for some users, prefer a safe default with an opt-in setting.

## What must never break

In order of importance. If a change helps one of these and harms one above it, say so in the pull request.

1. An existing file is never replaced unless the user chose to overwrite it.
2. The saved image or video is the one the user picked, not one from a neighboring post. The cases under **Known limitations** in [`README.md`](README.md) are gaps to close, not accepted behavior.
3. By default, a public page can't use the extension to reach the user's computer or private network. Collecting from the user's own local pages keeps working.
4. The user gets the best quality the site offers, not a thumbnail.
5. When files fail, the user is told which ones and why.
6. Only image and video files are written to disk.

## Pull request scope

- **One topic per pull request**, kept small and focused.
- **One open pull request at a time per code file.** If another open one changes the same file, wait until it is merged. `tests/unit.test.mjs` doesn't count. The **No shared code files** check fails on the newer pull request when both change a file under `extension/`. After the older one is merged, run the check again.
- **No new Chrome extension permissions** in `extension/manifest.json` without explicit maintainer approval.

## Testing

Run the unit tests and automated guardrails from the repository root before committing:

```bash
npm test
node tools/check-guardrails.mjs
```

- `npm test` runs `node --test tests/unit.test.mjs` and is required to pass before merging.
- **Bug fixes must include a regression test** that fails without the fix and passes with it.
- When browser behavior changes, run `npm test` in `tests/e2e`, which runs every offline suite (see `README.md` for setup), and state the result in your pull request.

## Changelog

- **Leave `CHANGELOG.md` alone unless you are making a release.** Open pull requests that each add an entry conflict with one another. If users will notice your change, or it makes the extension safer, write the entry under **Changelog entry** in the pull request description instead. For a security fix, say in plain words what is safer now, without steps for exploiting the old behavior.
- Do not change `version` in `extension/manifest.json` unless you are making a release.
- **When making a release,** collect the entries from the pull requests merged since the last version, together with anything under `## Unreleased`.
- When `version` in `extension/manifest.json` is bumped, add a matching heading at the top of `CHANGELOG.md` in the same commit using the format `## X.Y.Z — YYYY-MM-DD`. A unit test verifies this.
- **Merging a version bump publishes the release.** `.github/workflows/release.yml` tags it `vX.Y.Z` and adds `Bulkfetch.zip`, which the download links give. If that fails, run the workflow again from the **Actions** tab.
- Other merged changes reach users with the next release, so make one soon after merging a security fix.
- **Describe collect mode without naming specific sites** in `CHANGELOG.md`, changelog entries in pull requests, documentation, and templates.

## Privacy and user promises

Bulkfetch makes strict promises to users. Treat any change that breaks one as a defect:

- No accounts, analytics, tracking, or servers of our own. Requests go only to the sites the user is viewing, collecting from or saving from.
- No remote code. All extension code and bundled libraries live in the repository.
- Collect mode runs only while the side panel is open, reads page data only to locate the clicked video, keeps it in memory, and sends it nowhere.
- A public web page must never be able to use the extension to reach the user's computer or private network.
- An Alt+click never triggers the page, so collecting an item cannot follow a link or trigger a site action.

Because this repository is public:

- Use **made-up accounts, IDs, and links** in tests, fixtures, issues, and documentation.
- Never commit personal OS paths, credentials, API tokens, or real user data.

## Security disclosure

Do not open a public issue or pull request with steps for exploiting an unfixed vulnerability. Follow [`SECURITY.md`](SECURITY.md) to report security issues privately. Once a flaw is fixed, describe the fix rather than exploit steps.

## Accessibility

Follow **For contributors** in [`ACCESSIBILITY.md`](ACCESSIBILITY.md) when you change what the user sees or does.

## Terminology

Use the terms defined in [`GLOSSARY.md`](GLOSSARY.md) for user-facing text and documentation:

- **Item** (not entry, media, or asset)
- **Source** (not mode in user-facing text): **Selected tabs** or **Collection**
- **Ticked** (not selected or included)
- **Save order** and **Badge**

## License and dependencies

Bulkfetch is licensed under [`GPL-3.0-only`](LICENSE).

- Keep tooling and checks zero-dependency using built-in Node.js modules whenever possible.
- Only suggest a new third-party dependency with a **GPL-3.0-compatible license** and a clear justification.

## Code of conduct

All contributors are expected to follow the [`CODE_OF_CONDUCT.md`](CODE_OF_CONDUCT.md).
