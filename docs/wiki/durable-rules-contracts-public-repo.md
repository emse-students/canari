# Contracts the compiler does not check - what may never enter the public repository

`emse-students/canari` is world-readable and its history is permanent. Nothing scans for the leaks described here (the secret scanner only reports credentials it can verify), so the control is the author's habit at the moment of drafting. Read this before you write up a production investigation, paste a screenshot caption, add a test fixture, log a link or write a path.

## Where the code is

- `.github/scripts/tests/docs-private-guard.test.mjs` - fails on a private IP, an ssh alias, a workstation path or a hypervisor guest id in a tracked markdown, env template, shell script or ts/mjs comment.
- `frontend/src/lib/utils/logSanitize.ts` - `describeDeepLink(url)`; native twin `CanariDescribeDeepLink` in `frontend/src-tauri/gen/apple/Sources/canari/canari_push.mm`.
- `frontend/src/lib/utils/appLogRedact.ts` - the redactor of the exported in-app log.
- The private operations notes (outside the repository) - where access routes, host maps and identities go.

## Rules

### People, accounts and hosts

- **A measurement taken from production enters the repository as counts, dates, durations, route shapes, opaque ids and roles, never as people.** Because a `docker logs`, a `SELECT` or a user's screenshot carries real students' names, and the write-up is where they escape; the finding is almost always a distribution, which needs no name.
- **Rewrite an identity at the moment the paragraph is drafted, never "clean it up later".** Because `git` does not forget: a name removed later stays in history and every fork, so removal limits the damage and does not undo it. When a redaction becomes necessary, say plainly that history keeps the original instead of reporting the file as clean.
- **A test fixture is repository text: use a made-up name, never one copied from a screenshot or a log.** Because a copied name proves nothing a made-up one does not, and it ships to every reader for ever.
- **An opaque uuid may be written down; a `name` column, a display name or a screenshot caption may not.** Because a uuid is how a later session finds the same group again, and the others identify a person.
- **No sentence that would help a stranger reach something enters the repository: login names, which account holds which privilege, key file locations, removed second factors.** Because that is a map of someone else's machine drawn in public, and no scanner reports a bare login. Access goes to the agent's local memory or the private operations notes; the page keeps only the consequence the work needs. A fact worth hiding is a fact nobody re-reads, so a public copy of it also goes stale.
- **Do not write the host's own software inventory: other tenants' hostnames, human account counts, the name or exact version of a host-owned security agent, the address of its manager.** Because a version names exactly which published vulnerabilities apply, on a machine whose owner never agreed to it being public. The test is subtraction: replace each specific with its role ("a host-owned agent holds these three ports") and re-read; if no decision downstream changes, the specific was decoration.

### Logs and paths

- **Every deep-link log line goes through `describeDeepLink(url)`, never the URL.** Because a deep link carries post and conversation ids, invitation tokens, `returnTo` and OAuth callback parameters, and the in-app log is the one a member exports (`appLogRedact.ts` strips a query string but cannot tell a path id from a path word). It prints scheme and host, segments as words or `[seg]` (on `fr.emse.canari://` the host is the route and the first segment is already the id, so only the segment count shows), plus `+query` and `+fragment` flags, and `[unparseable]` for bad input. Enforced by: `describeDeepLink.test.ts`.
- **No path of one workstation enters the repository: a document names a location relative to the repository, a comment or error uses a placeholder (`<home>`), a fixture uses a generic name of the same shape.** Because a drive letter, home directory, user name or worktree folder describes one machine, is wrong on every other, and maps somebody's disk in public. A tool that needs a machine's own path reads it from local untracked configuration (a gitignored file or that machine's environment), never from a tracked file or a global setting shared with other projects. Enforced by: `docs-private-guard.test.mjs` (drive paths into a `Programmation` or `Users` tree).

## See also

- [estate-migration](infrastructure/estate-migration.md), [app-log-submission](app-log-submission.md), [mobile](frontend/mobile.md).
