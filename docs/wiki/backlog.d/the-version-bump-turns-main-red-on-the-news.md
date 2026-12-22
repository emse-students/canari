## The version bump turns main red until the what's-new is moved by hand (P2, 2026-12-22)

target: 1.12.2

Three times now (#5044, #5066, and the fix of 2026-12-22 for 1.12.2) the first pre-release of a new
version bumped `frontend/package.json` to a base version no what's-new names, and `guideNews.test.ts`
failed on `main` and on every open pull request until someone wrote the news. On 2026-12-21 that stopped
about thirty Dependabot pull requests at once.

The test is right: a stale news must not ship. What is wrong is WHEN it bites: after the bump, on
`main`, instead of before the cut. The fix belongs in the cut, not in the test: the release
preflight (or the bump) should refuse a first pre-release of `X.Y.Z` while neither a `whats-new-X-Y-Z`
guide nor `NO_NEWS_FOR = 'X.Y.Z'` is declared, so the news is written in a pull request before the
version moves. `release-preflight.sh` is owner-only: the change is proposed as a pull request for the
owner, with the gate's test.
