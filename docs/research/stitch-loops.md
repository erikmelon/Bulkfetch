# Using Google Stitch Loop to clean up the repo before making it public

Research date: 2026-12-24. Baseline: `main` at `3ee3c71` (version 1.9.0).

Question: how to set up Stitch Loop to clean up and improve this repository and prepare it for a change from private to public.

Labels used below:
- **Observed** is something read in a primary source or measured in this repo. The source is in brackets; see [Sources](#sources).
- **Inference** is a conclusion that no source states directly.
- **Recommendation** is a proposed action.

## TL;DR

- **No first-time setup should be needed.** Stitch Loop opened PRs #15–#26 here on 2026-12-23. Add loops to the existing workspace.
- **Use it for part of the work.** It suits ongoing code health and a "first-time reader" review. It is a poor fit for one-off chores, and nothing in the docs says it can change GitHub settings or check git history.
- **Add two loops** (text below), and add CI first. Stitch Loop tries to fix failing PR checks, but this repo had none at the baseline.
- **Do the rest by hand:** history secret scan, licence choice, branch deletion, repo name, description, topics and visibility.
- **Finish the security work before going public.** Security PRs and their descriptions become readable to everyone.

## What Stitch Loop does

**Observed:**
- It is an experiment from Google Labs, announced 2026-11-18, with a waitlist [blog]. The CLI README also calls it experimental [cli].
- Work flows through four stages: loops → context → suggestions → tasks. A task writes the code and opens a pull request [workflow].
- "A loop is not an instruction — it's a lens" [workflow]. A loop that one code change could resolve is "too narrow" [scope].
- Every workspace starts with three loops: security, latency and accessibility [start].
- Active loops run automatically every day [runs]. A run takes from 30 minutes to a few hours, and each loop is capped at 12 suggestions [start].
- Loops run independently. Overlapping loops give "separate results, not deeper results" [runs].
- It monitors CI on its PRs and tries to fix failures up to 3 times [tasks].
- On PRs it only responds to people with write access to the repository [tasks].
- Private and public repos are both supported, up to 5 per workspace [repos].

**Observed in this repo:** all 12 Stitch PRs are merged. At the baseline there were no GitHub Actions workflows, and `main` is not protected.

**Inference:** the workspace and GitHub App access still exist. This was not checked, because it needs the owner's Google sign-in.

## Which work fits

| Work | Use Stitch Loop? | Why |
|---|---|---|
| Dead code, duplicated logic | Yes | "Eliminate dead or unused code across the repository" is one of Google's own example loops [write] |
| README, onboarding, confusing docs | Yes, as a temporary loop | Matches the documented perspective pattern, "easily maintainable by new contributors" [write] |
| Vulnerabilities in current code | Yes, already on by default | The security loop scans the codebase and opens fix PRs [blog] |
| Move or delete internal docs | Better by hand | One-off, and the owner decides what may be public |
| Licence | Owner chooses | A legal decision; adding the file is then one small change |
| Secrets in the full git history | No | The docs describe analysing the repository, never its history. Use a dedicated scanner such as `gitleaks` |
| Deleting branches, repo name, description, topics, visibility | No | No such operation in the docs or REST API [api]. Task output is a pull request [tasks] |

"No" means no documented support was found, not that Google rules it out.

## Setup

### 1. Add CI first (recommendation)

Done after this research: `.github/workflows/test.yml` runs `node --test tests/unit.test.mjs` on every pull request and on pushes to `main`. All 101 tests passed locally on 2026-12-24. Without it, Stitch Loop has no CI result to react to and nothing flags a broken PR.

### 2. Check the connection

1. Sign in at <https://stitch.google.com/loop> and open the existing workspace.
2. Under **Context > Code**, check that this repo is listed and that the base branch is `main` [repos].
3. If it is missing, click **Add Repository** and install the GitHub App with **Only select repositories** [repos].

### 3. Add two loops

Click **Create loop**, choose **Add** under Custom loop, then **Fill in manually** [start]. An objective cannot be edited after creation [api], so check the text first.

**Loop A: code health (keep running)**

- Objective: `Eliminate dead, unused and duplicated code across the extension`
- Description:

  ```text
  Manifest V3 Chrome extension in plain JavaScript with no build step.
  Keep behaviour, permissions and minimum_chrome_version unchanged.
  Do not edit extension/vendor.
  Verify with: node --test tests/unit.test.mjs
  Prefer small, separate pull requests.
  Add changes users will notice to CHANGELOG.md under "## Unreleased". Do not bump the version.
  ```

**Loop B: ready for public readers (temporary)**

- Objective: `Repository is easy to understand, install and contribute to for someone who finds it on GitHub for the first time`
- Description:

  ```text
  The repo is private and will be made public. The product is named Bulkfetch.
  Look at the README, docs, file layout, naming and test instructions.
  Point out internal planning documents, but do not delete them.
  Do not choose a licence. Do not include secrets or personal data in pull requests.
  Changelog text must describe collect mode without naming specific sites.
  ```

The descriptions repeat rules from `CLAUDE.md` because no source says Stitch Loop reads that file. **Observed:** only 2 of its 12 PRs here changed `CHANGELOG.md`.

The three default loops already cover security, latency and accessibility, so do not add loops for those.

CLI alternative [cli]. Check the flags with `--help`, because they may change between releases:

```bash
npm install -g @google/stitch
stitch enable loop
stitch login
stitch status --flow loop
stitch find workspaces
stitch create loop --workspace <workspace-id> --objective "<objective>" --description "<description>" --dryRun
```

`stitch config set workspace <id>` writes `.stitch.json` in the repo, and `.gitignore` does not cover it. Avoid committing it by accident.

### 4. Review and merge

1. Wait for the run, then read each suggestion's solutions. Pick small scope and low risk first.
2. Click **Start** on one solution at a time. PRs that touch the same files can conflict; PR #27 was needed to combine and fix six earlier ones.
3. Archive irrelevant suggestions with a reason. Stitch Loop uses that feedback [review].
4. Review each PR and comment on it to request changes.

**Do not set `autonomyLevel` to `SUBMIT_ASSETS`.** The API docs describe it as "Generate suggestions, assessments, pull requests, and submit. No user input required" [api]. The launch post says "Nothing merges until you review the PR" [blog]. The sources conflict, and `main` has no protection to fall back on.

### 5. Finish by hand, in this order

1. Merge or close open Stitch PRs, security ones first.
2. Delete loop B, since its work is done.
3. Scan all branches and the full history for secrets. If a real secret turns up, revoke it before anything else.
4. Add the licence, and decide what happens to `Tab Image Downloader — Build Brief.md` and `docs/`.
5. Look through the screenshots on `stitch/pr-assets`, and the PR texts.
6. Delete the merged branches. **Observed:** 12 `stitch/*` and 2 `claude/*` branches have no commits missing from `main`. `stitch/pr-assets` has 16, and PRs #18, #20 and #22–#25 refer to it, so deleting it would probably break their images.
7. Update the repo name, description and topics.
8. Protect `main` and require the CI check.
9. Change the visibility last.

**Inference:** loops keep running daily after publication, so new Stitch PRs will be public. A security PR would then describe a flaw before the fix is released. Consider removing the security loop, or reviewing its suggestions in Stitch before starting any task.

## Unknowns

- Whether private code is used for training, how long it is kept, and how to opt out. No page read here says. Check the Privacy Notice and Terms in Stitch.
- Price, credits and plan limits.
- The GitHub App's exact permissions. The owner can see them under GitHub **Settings > Applications**.
- Whether Stitch Loop reads `CLAUDE.md` or `AGENTS.md`.
- How to give it a one-off task. The API docs say tasks can also be created "when users submit work directly" [api], but the guides only show starting from a solution.

## Sources

All accessed 2026-12-24. The docs pages carry no dates.

- [start] <https://stitch.google.com/loop/docs/get-started.md>
- [workflow] <https://stitch.google.com/loop/docs/how-stitch-loop-works.md>
- [repos] <https://stitch.google.com/loop/docs/connect-repositories.md>
- [write] <https://stitch.google.com/loop/docs/write-goals.md>
- [scope] <https://stitch.google.com/loop/docs/goal-scope.md>
- [runs] <https://stitch.google.com/loop/docs/how-goals-run.md>
- [review] <https://stitch.google.com/loop/docs/review-signals.md>
- [tasks] <https://stitch.google.com/loop/docs/run-tasks.md>
- [api] <https://stitch.google.com/loop/docs/api-reference.md>
- [blog] <https://blog.google/innovation-and-ai/models-and-research/google-labs/stitch-loop/> (2026-11-18)
- [cli] README, changelog and bundled skill docs in `@google/stitch` 0.14.2 (2026-12-18), <https://www.npmjs.com/package/@google/stitch>. Read, not run.
- This repo's branches, PRs and settings, through the GitHub API.

The CLI web page (<https://stitch.google.com/docs/cli/overview/>) returned no readable text, so the CLI steps come from the npm package. The GitHub App page could not be read from this session.
