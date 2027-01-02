## P2 - A real two-person group flagged `isGroup: false` cannot be told from a DM by its tree (left from the review of #5363)

target: 1.12.8

The marker (a signed group-context extension, type `0xF1CA`) and its server-side filter are BUILT and inert behind two shut gates; the mechanism, decisions and reviews are on [the page](../protocols/conversation-kind-marker.md). What is left is the order of the two flips, the census readings that gate them, and one open question. Retargeted to `1.12.8`, the marker flip (2027-01-01); the filter flip of the owner's 2026-12-31 sequence was built in #5608 and WITHHELD after a deep review (below).

### The filter flip is withheld (deep review of #5608, 2027-01-01)

The server filter stays OFF. Since 2027-01-01 it is the switch `KEY_PACKAGE_KIND_FILTER` (default off, [how](../protocols/key-package-pool-kind-filter.md#the-server-never-hands-out-a-package-a-marked-group-would-refuse-decision-2)), so flipping it is a variable and a deploy. Opened alone, ahead of the marker, it would: (1) drop from the BULK claim (`getUserDevices`, read by every DM creation and every group create or add) any device whose only row is a legacy static package (~90% of devices by the census), so a dormant user is unreachable (`peer-has-no-device`) or left out with no pending row, for a refusal that protects nothing while no group is marked; (2) republish nothing: the republish is the client's (`remintLegacyOneTimePool` and the fallback rotation, on each connection, with or without the filter), so it does not bring the census to zero sooner; the owner's premise "each app republishes, invitees are only added a bit later" was false. The filter therefore flips only TOGETHER with the marker, or after the bulk claim serves a legacy package while the marker is shut. The gate is the `it.failing` test in `devices.controller.kind-filter.spec.ts` ([why, in the kind-filter page](../protocols/key-package-pool-kind-filter.md#why-the-filter-is-not-opened-ahead-of-the-marker-deep-review-of-5608-2027-01-01); the owner confirms or amends: [open question](../open-questions.md)). **Mobile remint (1.12.4):** the pool turns over through the client-side remint of 1.12.4 (`reconcilePublishedKeyPackages` then `remintLegacyOneTimePool`, after each key package round) on each connection, not through the server; the census falls by itself as devices reconnect and the 84-day expiry runs out the rest (late March at the latest). A device that never reconnects keeps its legacy pool either way.

### The flip sequence (owner, 2026-12-30), and the first census reading

_The owner answered on 2026-12-31 (evening); the heading keeps its first date so existing links hold._

**First census reading, 2026-12-30, production, read-only: NOT ZERO.** Served one-time packages: 54319, lacking the type 52993; served fallback (last-resort) rows: 1071, lacking it 969. Every one-time package expires by itself in 84 days (late March), the pool turns over faster as devices reconnect and remint it.

**Owner, 2026-12-31: *"Retirer les anciennes clés côté serveur"*.** The two gates no longer flip together. Right after the `1.12.5` stable (2027-01-02) the server stops SERVING packages lacking the type, which is non-destructive (no row is deleted, the filter alone), and clients republish at their next connection. The marker follows once the census reads ZERO.

| When | What |
| --- | --- |
| 2027-01-02 | the `1.12.5` stable ships; the census is read again BEFORE the filter flip |
| `1.12.6` (stable 2027-01-09) | ~~`KEY_PACKAGE_KIND_FILTER` set to `1`, alone~~ WITHHELD (see above); the census is only read |
| 2027-01-10 | census reading 1 (after the filter; must trend to zero as devices reconnect) |
| 2027-01-17 | census reading 2, a week later; ZERO twice a week apart lifts condition 2 |
| `1.12.8` (stable 2027-01-23) | `CONVERSATION_KIND_MARKER_OPEN` flips to `true` (with the filter, unless the bulk claim serves legacy by then) |

**What an inviter sees for a device that has not reconnected** (read in the code, 2026-12-30). A one-time package lacking the type is passed over by the claim; a device whose only servable row is a legacy static or last-resort one gets the typed 404 `lacks_conversation_kind`. The client reads it as the device's lag: `keyPackagePublication` says `published`, `refusalRetiresInvitation` is false, so a pending invitation is KEPT and joins once the device reconnects and publishes a current package. Nothing is retired, nothing loops (an event ends the wait, never a clock), and no group is created unmarked in its place. Before this change the sweep logged that case as "a reason this build cannot judge"; it now says the device predates the conversation kind (`actions.ts`, test in `actions.pendingKeyPackageAnswer.test.ts`). While the marker gate is shut the filter only delays a device; the marked-group refusal (`KeyPackageLacksConversationKindError`) concerns the later phase.

**Measure:** `tools/read-only-sql/key-package-kind-served.sql` counts the served rows per table as `new` / `old` / `unreadable` in one read-only query (verified against a real PostgreSQL with synthetic packages); the exact per-row census `tools/key-package-kind-census/` stays the reading that lifts condition 2. **Left: the census readings (lead, 2027-01-10 and 2027-01-17) and the marker flip in `1.12.8`, blocked on a ZERO read twice a week apart and on the filter question; nothing buildable remains.**

**Do not open either gate while the `it.failing` test still fails, unless the owner accepts its cost by name** (the switch does not enforce this).
