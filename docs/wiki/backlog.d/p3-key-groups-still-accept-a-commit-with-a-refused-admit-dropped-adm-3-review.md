## P3 - Key groups still accept a commit with a refused admit dropped (ADM-3 review, 2026-10-26)

target: 1.10.1

_2026-12-09: planned `1.10.1`: `1.10.0` holds in-flight work only (was `1.9.1`, shipped)._

_2026-12-09: retargeted from `1.9.1` (shipped 2026-12-08)._

A conversation's gate refuses the whole commit when it may not admit someone (ADM-3); a key group's
gate still accepts it and drops that admit. Owed: decide whether key groups follow the same
whole-commit rule, and the client rebuild it needs, with a spec on each side.

**Decided by the lead on 2026-11-12, under the owner's delegation: key groups follow the conversation rule and refuse the whole commit** ([mls-protocol](../protocols/mls-protocol.md#an-add-enrols-its-people-with-the-accepted-commit-2026-10-25)). **Not built yet, and not small:** the key-group Add (`graine/distributionGroup.ts`) reads no `admit_refused` today, so the server half alone would stall every grant that races a kick. Both halves land together, with a spec on each side: the gate refuses in the `admitClaims` loop of `MessagingService` for a key group too, and the key-group Add rebuilds without the named people. MLS gate and client: an agent of its own, with an adversarial review.

**Brief for an agent (2026-11-12; MLS gate and client - opus, adversarial review before the merge, the PR born `--draft`, ONE pull request so neither half ships alone).** (1) Server: in `MessagingService`'s commit transaction (`apps/chat-delivery-service/src/services/messaging.service.ts`, the `admitClaims` loop, `ADMIT_REFUSED`), a key group's refused admit is no longer dropped from `admitted` while the commit is accepted: it refuses the WHOLE commit with the same typed answer a conversation gets (`admit_refused` naming the people, nothing advanced), through the path the conversation refusal already takes - read how that path is chosen today and make the group kind NOT a branch of it. The `heldKeyPackages` drop below it (an account being erased, a revoked device) stays a drop for both kinds, as its comment explains. Spec: a key-group commit naming an unentitled person is refused whole and nothing is written; an entitled one is accepted. (2) Client: the key-group Add (`frontend/src/lib/graine/distributionGroup.ts`, and the native mobile path if it builds its own Add - check `src-tauri/src/mobile/`) reads that refusal the way `addDevicesRebuildingOnRace` (`frontend/src/lib/utils/chat/commitRace.ts`) does: rebuild without the named people, each pass drops at least one, none left = abandoned and logged. Prefer CALLING that helper over a copy. Test: a refused admit is rebuilt without that person and the grant to the others lands. (3) Wiki: [mls-protocol](../protocols/mls-protocol.md#an-add-enrols-its-people-with-the-accepted-commit-2026-10-25) loses the key-group exception; this entry is deleted with its roadmap row. Owed after a pre-release: one rig pair (a grant racing a kick) reading no stalled grant.
