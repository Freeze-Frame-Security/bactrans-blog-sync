# Repo audit: bactrans-blog-sync (2026-12-13)

Scope: full git history, all branches and PR refs, the Actions workflows, the sync script and its
dependencies. Audited at `main` = `8899053`.

> **This repo is public, so this file is too.** It records what was checked and what to do. It
> does not describe internal repo or org settings, or how anything could be abused. Those details
> went to the owner privately.

## TL;DR

1. **No credentials anywhere in the git history.** Every object on every branch and PR ref was checked. **Nothing to rotate.**
2. **The hourly sync has not run since 2026-08-04.** GitHub disabled the scheduled workflow for inactivity. Re-enable it **only after PR #3 merges**; the run order is in §6.
3. **Recommendation: this repo should not stay public.** Move the job into the private site repo (best), or make this repo private (§4).
4. Added by this audit: an offline test suite with no network and no secrets, CI on Node 20/22/24, and three bug fixes with fail-before/pass-after tests (fixes PR, branch `claude/sync-fixes-2026-12`).

## 1. What it does

```
GHL "BAC Blog"            this repo                                 site repo (private)               Cloudflare
GHL blogs API       ──▶   sync.yml, hourly at :17 + manual    ──▶   src/content/blog/<slug>.json ──▶  build ──▶ bactrans.com/blog/*
rendered post pages       scripts/sync-ghl-blog.mjs                 (push = auto-deploy)
Squarespace /bacblog      (fallback for excerpt-stub posts)
```

- **Trigger:** `schedule: '17 * * * *'` plus `workflow_dispatch`. That is the only schedule.
- **Job steps:**
  1. Check out this repo, then `npm ci` (one direct dependency, `node-html-parser` 7.1.0, locked with integrity hashes).
  2. Check out the site repo.
  3. Run the sync.
  4. Commit and push `src/content/blog` to the site repo if it changed.
- **Deploy path:** a successful run that changes content **is a production deploy** of bactrans.com/blog. Merging to *this* repo's `main` deploys nothing by itself. It changes what the next scheduled run publishes.
- **Script logic:**
  1. List published posts (50 per page).
  2. For each post, fetch the rendered page and parse `__NUXT_DATA__` (the API gives no body).
  3. If the body is an excerpt stub, pull the full article from the old Squarespace page. If that fails, skip the post.
  4. Sanitize to an allow-list of tags and attributes, and write `<slug>.json`.
  5. Delete every `*.json` that was not written in this run. (Changed by PR #3: only files the sync wrote are deleted, and never from an empty listing or a run where a post failed.)
- **Runtime:** about 20 s per run.

## 2. Exposure sweep (full history)

**Method.** I ran gitleaks-style regexes over every object in the repo: all branches, `refs/pull/*`, and unreachable objects. The patterns covered API keys and tokens (GHL PIT, GitHub, cloud, payment, chat-webhook formats), JWTs, private-key headers, credential assignments, IP addresses and email addresses. I also ran a high-entropy string pass, reviewed all commit messages, and listed every URL. The gitleaks binary itself could not be downloaded in the audit sandbox, so the same rule classes were applied by hand.

**Result: no credentials of any kind, at any point in history.** Workflows only reference `${{ secrets.* }}`, and `.gitignore` covers `.env`.

### ROTATE NOW

None.

### Low-severity public information (no action strictly required)

- **The README names the private site repo and the GHL location and blog IDs.** The IDs are identifiers, not credentials. They can be moved out of the README if the repo stays public.
- **The README says where a local copy of the GHL token is kept.** Prefer a password manager, and remove that line if the repo stays public.
- **Commit author emails are public.** That is normal for git. Use a GitHub `noreply` address for future commits to public repos.
- **Some PR descriptions discuss sanitizer gaps in detail.** Security discussion is better kept in a private repo until fixes ship.
- **Actions run logs on a public repo are publicly readable while retained.** The tests in this PR pin that the GHL token is only ever sent in a request header and never appears in a URL or a log line.

## 3. GitHub Actions review

| Check | Result |
|---|---|
| `pull_request_target`, or secrets reachable from fork PRs | None. `sync.yml` runs only on schedule or manual dispatch. The new `ci.yml` uses `pull_request` and needs no secrets. |
| Untrusted input interpolated into `run:` steps | None. |
| `GITHUB_TOKEN` permissions | `sync.yml` sets no `permissions:` block. Recommend `contents: read` (P1). |
| Action pinning | Pinned by tag, not commit SHA (P4). |
| Runtime | `node-version: 20`, which reached EOL on 2026-04-30. CI now tests 20, 22 and 24 (P5). |
| Schedule liveness | GitHub disables schedules on public repos after 60 days without repository activity. The job only pushes to *another* repo, so nothing here ever reset the clock. PR #1 adds a monthly keepalive commit. |
| Job timeout | None, so a hang would hold the runner for the 6-hour default. **Fixed** in the fixes PR (`timeout-minutes: 15`). |
| Push race | `git push` has no rebase or retry. If the site repo moves mid-run, that run fails and the next hour retries (P7). |

## 4. Should this repo be public?

**Recommendation: no.**

The only reason given for making it public is free Actions minutes, and the saving is small:

- **Cost if private:** each run is about 20 s and is billed as 1 minute, so roughly 744 min/month.
- **Free allowance:** GitHub Free orgs get 2,000 private-repo minutes/month; Team gets 3,000.
- **Caveat:** the pool is shared across the org's private repos, so check Actions usage under billing before switching.

Against that saving:

- The job holds a write credential for the production site, and a public repo makes that pipeline a visible, documented target.
- Security discussion in its PRs is public before fixes land.
- Nothing external uses this repo.
- Being public is what caused the 60-day schedule auto-disable.

**Best option: move the script and workflow into the site repo itself.** The job then pushes with that repo's own `GITHUB_TOKEN` (`contents: write`). That removes the cross-repo credential entirely and makes the keepalive unnecessary.

*Check first:* a push made with `GITHUB_TOKEN` does not trigger other GitHub Actions workflows. A Cloudflare Git-integration build (a webhook) still fires. A GitHub Actions deploy workflow would not, and would need an App token instead.

**Minimum option: make this repo private.** It has no forks to leave behind.

## 5. Bugs and fixes

| # | Severity | Bug | Status |
|---|---|---|---|
| B1 | High (ops) | Hourly sync silently disabled since 2026-08-04 | PR #1 (keepalive), plus a manual **Enable workflow** click (§6) |
| B2 | High (data loss) | The prune deletes any `*.json` not written in this run: site-authored posts, and every post if the listing is empty or a transient failure skips posts | PR #3 |
| B3 | Medium | `sanitize()` URL-scheme and script-element handling | PR #2 |
| B4 | Medium | The Squarespace fallback spliced decoded alt and caption text into HTML. Alts containing `"` were cut short, and caption text written like a tag turned into markup. | **Fixes PR** |
| B5 | Medium (latent) | `parseRenderedPost()` used the *first* post-shaped object on the page. If the payload carries another post first, the wrong title, body and image are published under the slug. | **Fixes PR**: prefers the object whose `urlSlug` matches, and falls back to the first as before |
| B6 | Medium (latent) | The listing loop ended only on a short page, so a listing that repeats instead of advancing looped until the 6-hour cap | **Fixes PR**: fails the run before any write, 200-page cap, job timeout |
| B7 | Low | The external-link check uses `href.includes('bactrans.com')` rather than comparing hostnames (cosmetic: affects only `target`/`rel`) | Not fixed. It sits in the hunk PR #2 rewrites, so fix it there afterwards. |
| B8 | Low | A real GHL post under 60 words counts as a stub. With no Squarespace source it is never published. | Proposal P6 (changes what gets published) |

## 6. Re-enable runbook (order matters)

1. Merge **PR #3** first. Otherwise the first run deletes the site-authored post `bac-milestones-25-years.json`. PR #2 and the fixes PR are independent of it. All of them merge cleanly together, which I checked with `git merge-file`, and the full suite passes on every combination.
2. Merge **PR #1** (keepalive), or do the §4 move instead.
3. **Actions → "Sync GHL blog → bactrans-site" → Enable workflow**, then **Run workflow** once.
4. Expect about 4 months of new GHL posts in one commit to the site repo, which auto-deploys. To preview, run the script locally with `--dry-run` (README).
5. Do not merge or reuse the stale branches `claude/friendly-newton-2xkzr8` and `claude/friendly-newton-c2ep2d`. They duplicate #1 and #3, and `c2ep2d` conflicts with #3. Delete them after #1 and #3 land.

## 7. Proposals (not implemented: they change permissions, auth or production behaviour)

- **P1:** `permissions: { contents: read }` in `sync.yml`.
- **P2:** give the site-repo credential only to the final push step, not to the steps that run npm code. Either check out with `persist-credentials: false` and add the key at push time, or push from a second job that runs no npm code.
- **P3:** keep the sync's secrets in a GitHub environment restricted to `main`, require PRs and the `CI` check on `main`, and turn on secret scanning with push protection and Dependabot security updates.
- **P4:** pin actions by commit SHA, and let Dependabot (github-actions) bump them.
- **P5:** move `sync.yml` to Node 22 or 24, and to `actions/checkout@v5` and `actions/setup-node@v5`.
- **P6:** only treat a body as a stub when it has stub markers (`excerpt-thumb`, `entry-more-link`, `data-read-more`, or a `/bacblog/` link), so that short native posts publish.
- **P7:** in the push step, `git pull --rebase` and retry the push once.
- **P8:** dependency update. `npm audit` reports 3 moderate advisories in `css-what`, through `css-select` and `node-html-parser` 7.1.0. They are not reachable here, because every CSS selector the script uses is a hardcoded literal. `node-html-parser@9.0.21` clears them, and **all 32 tests pass on it unchanged**. It is a major version bump, though, so do one `--dry-run` against live posts first.
- **P9:** failure alerting. Today, neither a red run nor a disabled schedule notifies anyone.

## 8. Tests and CI (added by this audit)

- `npm test` runs `node --test test/*.test.mjs`. It needs no network and no secrets.
- `test/helpers/stub-fetch.mjs` is a `node --import` preload that replaces `fetch`. It serves the listing, rendered pages and Squarespace pages from a JSON config, records every call, and **throws on any other host**.
- `test/helpers/harness.mjs` runs the **unmodified** script in a child process against a temporary output directory, with a fake token.
- `test/sync.test.mjs` has 26 tests. They pin the current behaviour:
  - request parameters and headers, and that the token never appears in URLs or logs
  - the document shape and its defaults
  - image normalisation and read time
  - pagination
  - the error path, `--dry-run` and pruning
  - idempotence
  - the sanitizer allow-list
  - stub detection and the self-heal and skip paths
- The suite **passes unchanged on `main`, on PR #2, on PR #3, and on #2 and #3 merged**.
- `test/regressions.test.mjs` (fixes PR) has 6 more tests. Four fail on `main` and pass with the fixes; the other two guard unchanged behaviour.
- `.github/workflows/ci.yml` runs on PRs and on pushes to `main`, on Node 20, 22 and 24. It has `contents: read`, `persist-credentials: false`, a 10-minute timeout, and no secrets.

## 9. Not verified here

- The live `__NUXT_DATA__` shape. The blog host was not reachable from the audit sandbox, so fixtures are synthetic. PR #2's author verified the live pages against the same parser.
- Repo and org Actions settings, which the sandbox could not read.
- Run logs, which have all expired.
- Node 20 locally. CI covers it.
