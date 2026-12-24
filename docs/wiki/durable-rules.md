# Durable rules - the constraints this codebase has cost to learn

A durable rule is a constraint that held up after something broke or nearly broke, and that no compiler
and no test fully guards. Each one is a single bullet on an area page: the rule in one sentence, the
reason in one sentence, and the test or file that enforces it when there is one. Stories and dates are
not kept here; git and `CHANGELOG.md` keep them.

**How to find yours.** Pick the area below that matches what you are about to touch, open its pages and
read them whole before you write anything: the bullets are ordered by consequence (data loss and
security first), so stopping early is safe. A rule you need is usually named by a symbol or file you are
about to edit, so searching the pages for that name also works.

**How to add one.** One bullet on the page of its area: `**The rule.** Because <reason>. Enforced by:
<test or file>.` A rule a test enforces needs only the line naming the test. If the reason needs more than
a sentence, the explanation goes on the topic page it belongs to and the bullet links there. A page stays
under 3,000 words; a bigger area becomes another page listed here.

**How to remove one.** A rule goes when the code it constrains is gone or when another rule already says
it. Say so in the pull request.

What applies to every task, whatever the area, is in `CLAUDE.md`.

## Product philosophy - sovereignty

- **Prefer self-hosted or EU options, send third parties the minimum, add no engagement algorithms.**
  Because the owner's charter says Canari is sovereign and secure, collects and sells no data, and uses no
  algorithm to capture users beyond what is necessary (the principles are in [principes](../principes.md)).
  A new third-party recipient is a line in the [register of processing](compliance/register-of-processing.md)
  AND a line in the privacy policy, written together.
- **Security stays quiet for the ordinary user: no banner, no new friction; fingerprints and hashes are for experts who look.**
  Because the owner decided it (2026-12-24, [decision](decisions/2026-12-24/hardening-decisions-of-2026-12-24.md)).

## The areas

Some areas span two page families with similar names. Touching push or notifications on a phone? Open
[mobile-push-and-notifications](durable-rules-mobile-push-and-notifications.md) AND
[native-push-and-native-state](durable-rules-native-push-and-native-state.md). Touching a workflow, a
release or a dependency? Open the `release-*` pages AND the `ci-*` pages. Touching a screen? Open the
`ui-*` pages AND the `screens-*` pages. Touching a contract, a test or the rig? Open the `contracts-*`
pages AND the `contracts-tests-*` pages.

### Keys, state and membership (MLS)

- [durable-rules-mls-membership-admission](durable-rules-mls-membership-admission.md): Who may enter a group, how seats and admission are checked, how re-admission differs from eviction, and which dead ends are deliberate.
- [durable-rules-mls-membership-recovery](durable-rules-mls-membership-recovery.md): How the commit log and join base stay repairable, how refusals are classified and retried, and how recovery paths log.
- [durable-rules-mls-routing-cleanup](durable-rules-mls-routing-cleanup.md): What a group owns and how its residue is collected, how durable markers are discharged, how decrypt failures are classified, and how the cross-client rig grades them.
- [durable-rules-mls-routing-membership](durable-rules-mls-routing-membership.md): How a device is evicted, joins and is routed to, why recovery loops must terminate, and the addressing and compatibility rules for MLS frames.
- [durable-rules-mls-state-at-rest-and-wipe](durable-rules-mls-state-at-rest-and-wipe.md): Rules for the at-rest device key, PIN change re-sealing, unlock paths and erasing a revoked or reset device.
- [durable-rules-mls-state-writes](durable-rules-mls-state-writes.md): Rules for writing and replacing the MLS state: checkpoints, the send ratchet, key packages, state ownership and which browser tab may write or act.

### Message delivery and ordering

- [durable-rules-delivery-diagnosis-and-guards](durable-rules-delivery-diagnosis-and-guards.md): How to read evidence before naming a cause, when not to fuse code, and the layout and control-character guards from the same reviews.
- [durable-rules-delivery-drain-and-history](durable-rules-delivery-drain-and-history.md): How the mailbox drain, its barriers and locks, the repair triggers, the frame ledger and the history exchange stay deadlock-free, bounded and convergent.
- [durable-rules-delivery-sending](durable-rules-delivery-sending.md): How a message is ordered, stored atomically, identified and converged across devices, and how its push and logs are sized and kept safe.

### Communities and salons

- [durable-rules-channels-key-groups](durable-rules-channels-key-groups.md): Rules for the community key-distribution group, member departures, event audiences and tamper checks in Graine.
- [durable-rules-channels-lifecycle](durable-rules-channels-lifecycle.md): Rules for creating, listing, announcing, governing and deleting communities and salons without losing local state.

### Edge, nginx and server-side calls

- [durable-rules-edge-fetches-and-service-calls](durable-rules-edge-fetches-and-service-calls.md): Deadlines, caching of upstream answers, fetching untrusted bytes, and how services call each other.
- [durable-rules-edge-nginx-cloudflare](durable-rules-edge-nginx-cloudflare.md): Who owns each header, what the edge may cache, CSP and CORS traps, throttle keys, and topology and reachability lessons.
- [durable-rules-edge-public-head](durable-rules-edge-public-head.md): How the SSR head, sitemap and public previews stay correct and gated, and which origin a client calls.

### Services: associations, calls, sessions, migrations, storage

- [durable-rules-services-association-rights](durable-rules-services-association-rights.md): One predicate per association right, served capabilities, colour identity and markup escaping.
- [durable-rules-services-calls-presence-sessions](durable-rules-services-calls-presence-sessions.md): Session rotation and sign-out, presence per connection, socket-end classification, and end-to-end encrypted call media.
- [durable-rules-services-forms-cotisations-bookings](durable-rules-services-forms-cotisations-bookings.md): Tier tags, ranked purchases, locks, form pricing dimensions, anonymity and booking constraints.
- [durable-rules-services-migrations-storage-infra](durable-rules-services-migrations-storage-infra.md): Frozen migration baselines, safe deletion of volumes and hosts, and compose, proxy, probe and backup traps.
- [durable-rules-services-moderation-and-carte](durable-rules-services-moderation-and-carte.md): How blocks and reports are enforced and retained, and how the carte poster and PDF are rendered without drift.

### Contracts, tests and measurement

- [durable-rules-contracts-claims-and-gates](durable-rules-contracts-claims-and-gates.md): How to write status, version and behaviour claims, handle owed measurements, and build gates that really look at what they promise.
- [durable-rules-contracts-public-repo](durable-rules-contracts-public-repo.md): What may never enter the public repository (people, access maps, host inventory, workstation paths, deep-link text) and how to write production findings.
- [durable-rules-contracts-rig](durable-rules-contracts-rig.md): Rules for the cross-client test rig - identity keys, build provenance, preconditions inside gestures, parking, pointer state and pane counts.
- [durable-rules-contracts-seams](durable-rules-contracts-seams.md): Rules for seams the compiler cannot see - persisted formats, generated-contract copies, validators and fixtures, shared rules, single writers, caches, notification floors, Svelte effects.
- [durable-rules-contracts-tests-gates-and-logs](durable-rules-contracts-tests-gates-and-logs.md): Rules for test gates that must really run, dev-server reloads, rate-style logging and failure paths.
- [durable-rules-contracts-tests-rig-checks](durable-rules-contracts-tests-rig-checks.md): How cross-client rig checks must pick subjects, prove preconditions and give honest verdicts.
- [durable-rules-contracts-tests-rig-mechanics-and-probes](durable-rules-contracts-tests-rig-mechanics-and-probes.md): How rig scripts are written and read, plus probes, fixtures and comparisons that must be proven able to fail.
- [durable-rules-contracts-tests-seams-and-wire](durable-rules-contracts-tests-seams-and-wire.md): Contracts no compiler checks: NestJS entity and route registration, Postgres types and driver shapes, workers, payload fields, typed errors.

### Release, CI and dependencies

- [durable-rules-ci-dependencies-and-toolchain](durable-rules-ci-dependencies-and-toolchain.md): Rules for bun/cargo lockfiles, version pairs, removing dependencies, Dependabot config and the automatic-merge ceiling with its cross-version fixtures.
- [durable-rules-ci-deploy-and-scripts](durable-rules-ci-deploy-and-scripts.md): Rules for deploy scripts, environment rendering, the dev fictional-data estate, migrations and silent shell/Git traps (stdin draining, pipefail, CRLF, GITHUB_TOKEN pushes).
- [durable-rules-ci-gates-and-proof](durable-rules-ci-gates-and-proof.md): How to prove a CI gate, scanner or nginx check can actually say no, and how to read native-build and alert reports honestly.
- [durable-rules-ci-shipping-and-hygiene](durable-rules-ci-shipping-and-hygiene.md): The owner's migration hold, data repair order, client floor, JSON body limit, readings triage and worktree cleanup rules.
- [durable-rules-ci-workflow-wiring](durable-rules-ci-workflow-wiring.md): How to wire release workflows and gates so a check can fail and is seen to run, plus automation identity and dependency-hold rules.
- [durable-rules-release-dependencies](durable-rules-release-dependencies.md): The datastore-major ceiling, overrides, Dependabot's blind spots and scoped advisory suppressions.
- [durable-rules-release-deploy](durable-rules-release-deploy.md): Where secrets live, how the rolling deploy replaces services without a 502, and the rules for cutting a pre-release or stable (readings, notes, tags, markers).
- [durable-rules-release-pull-requests](durable-rules-release-pull-requests.md): How a pull request merges, why a push to an armed one is lost, stacked and conflicting PRs, and how to build a CI gate that cannot lie.

### Mobile apps and native shells

- [durable-rules-mobile-native-platform](durable-rules-mobile-native-platform.md): Tauri/Android/iOS seam rules: logs, capabilities and scopes, HTTP stacks, Back and history handling, pickers and IPC, prompts, manifests, and how to read a test device.
- [durable-rules-mobile-offline-and-mail](durable-rules-mobile-offline-and-mail.md): What must queue or say "needs a connection" offline, how the mail client keeps its credential and its Android background watch, and the Tauri native-socket constraints.
- [durable-rules-mobile-push-and-notifications](durable-rules-mobile-push-and-notifications.md): How native push and banners decode, build and clear: sealed files for background readers, frame discriminators, banner builders and the "seen" mechanism for notices.
- [durable-rules-native-push-and-native-state](durable-rules-native-push-and-native-state.md): Rules for push registration, notification actions, the NSE and shared native state, identity placeholders, destructive repairs and reconnection.
- [durable-rules-native-webview-and-shell](durable-rules-native-webview-and-shell.md): Rules for the Tauri WebView and native shell: relative URLs, CORS origins, cookies, keyboard and safe-area layout, Android config, updates.

### Interface, text and layout

- [durable-rules-screens-errors-and-state](durable-rules-screens-errors-and-state.md): Classifying errors at the throw, Svelte effect and teardown pitfalls, chat-state derivation and text folding.
- [durable-rules-screens-layout](durable-rules-screens-layout.md): Stacking and portals, page widths and container sizing, shared widgets, scrolling under the bottom bar, and tap-path performance rules.
- [durable-rules-screens-strings-push-and-vendors](durable-rules-screens-strings-push-and-vendors.md): Paraglide and native string rules, push wording by locale, show-once announcements, and keeping a vendor's name to one layer.
- [durable-rules-ui-code-scanning-and-duplication](durable-rules-ui-code-scanning-and-duplication.md): Log sanitisers, CodeQL alerts, declared and undeclared duplication gates, and the skipped-job release gate.
- [durable-rules-ui-components-and-text](durable-rules-ui-components-and-text.md): Shared UI components, what text a member may read, Svelte 5 screen-state traps and the PIN gate.
- [durable-rules-ui-layout-overlays-and-touch](durable-rules-ui-layout-overlays-and-touch.md): Modals, popovers, the z-index ladder, CSS and scrollbar traps, and touch-gesture rules.

### Tooling, repositories and the shared host

- [durable-rules-gotchas-tests-and-repos](durable-rules-gotchas-tests-and-repos.md): Traps in pushes, Windows shells, lockfiles, linters, lock-wait integration tests and the cross-client rig that make a result report something untrue.
- [durable-rules-gotchas-tooling](durable-rules-gotchas-tooling.md): Traps in editing, testing, CI, measurement, host operations and credentials that belong to no one subsystem.
- [durable-rules-shared-host](durable-rules-shared-host.md): What binds every command on the school-hosted machine: what needs the IT department, safe operation, restores and moves, and edge origins.

