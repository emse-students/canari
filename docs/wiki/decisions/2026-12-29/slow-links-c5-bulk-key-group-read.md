# The key-group reads of a cold boot are one bulk request, and a bulk answer never decides a removal (2026-12-29)

**Decision (lead, reversible):** build C5 of the weak-network audit as `GET /api/channels/workspaces/key-group-reads`:
per community `{ groupRef, members, revokedLeaves }`, the client falling back to the per-community routes on an
older server (a dated shim in [legacy-compatibility](../../legacy-compatibility.md#2027-02-15---the-per-community-key-group-reads-for-a-server-without-key-group-reads-2026-12-29)).
A stale roster keeps today's behaviour: any destructive outcome (a stray user, a revoked leaf) is confirmed by running the
pass again on the live routes.

**Why.** A cold boot (the first pass of a process: the convergence record is session memory) read `members` then
`revoked-leaves` for each community, two serial levels each. The audit ranked it 6th, "2 RTT and ~3 requests per
community per boot" ([audit 3.10](../../frontend/weak-network-audit-2026-11-10.md#310-built-2026-12-29---c5-the-key-group-reads-of-a-cold-boot-are-one-request)).
`key-group-versions` already spares a converged resume, so the bulk read is asked only by a pass that actually runs.

**Options refused.** Carrying the key group's reference with the GroupInfo: the join reads it after MLS is ready (the
GRP-4 order) and the GroupInfo is the capability to external-join. Asking the bulk read at load start: a resume
whose communities all skip would pay it for nothing. Trusting the bulk roster for a removal: it is read before the
pass's tree read.

**Charter.** Principle 2 (the essential is never lost): no removal is decided from an older answer. Principle 7
(simplicity): one reader behind both revocation routes.

**To reopen:** a reading showing the confirming pass runs on most boots (the bulk answer is then stale by design,
and the saving is gone).

## The mechanism in full

`GET /api/channels/workspaces/key-group-reads?ids=` answers, per community, `{ groupRef, members,
revokedLeaves, revokedLeavesTooLarge, refusal }`: the key group's id and epochs (never its GroupInfo, which
is the capability to external-join), the roster exactly as `workspaces/:id/members` serves it, and the
revocation listing exactly as `GET mls/groups/:id/revoked-leaves` serves it (social-service asks chat-delivery's
internal `POST mls/revoked-leaves-lists` once per slice; one reader, `readRevokedLeavesListing`, sits behind the
member route and the internal one). Each item is its own verdict, as in `boot-reads`.

**What it replaces, and what it does not.** A roster pass read `members` then `revoked-leaves` (two serial
levels, per community). It does NOT replace the join's read of the reference (it carries this device's seat and
stays after MLS is ready, the GRP-4 order) or `key-group-versions` (a converged resume still skips the pass and so
asks nothing). **It is asked by the first pass that runs**, never when the load starts: one request covers every
community of the load (`CommunityBootReads.takeKeyGroupRead`: the plan lives in the load's own handle, cleared by
its release). **NO SERVICE-WIDE SLOT** (deep review of #5528): the walk hands the handle's reader to ITS OWN roster
pass (`ensureCommunityDistributionGroup` -> `reconcileDistributionGroupRosterReported(..., takeBulk)`) and nowhere
else, so a removal (`commitRemoval`) or a departure (`departureCommitter`) pass has no bulk source and always reads
live: a member who left during the load walk is read from the live roster, never from the t0 answer. The roster
lane never lets a caller without a source share a waiting pass that carries one. The route is throttled per user
(`KEY_GROUP_READS_PER_MINUTE`), and chat-delivery gates each group like the member route (`userId` admitted by an
active device row; a group it is not admitted to carries no `held`).

**A bulk answer settles only "nothing to do".** It is read before the pass's own tree read, so it can be older
than a live read: a member admitted since would read as a stray. `reconcileOnce` therefore confirms every
destructive outcome (a stray user or a revoked leaf) by running the pass again on the live routes, past the
session's revocation-answer cache. A stale answer can only MISS a removal, and only in the load's own walk: the
departure committer's live pass catches it. A key group whose id is not the one this device holds, a refused
item, a failed request and a listing past the server's row bound all leave the pass on its own routes. The client
parses a carried listing with the GET's own parser (`parseRevokedLeavesListing`); one that does not parse is
warned and the GET is asked, never read as "none revoked".

## The shim in full

**Site:** `ChannelService.takePlannedKeyGroupRead` / `readKeyGroupReads` and the live branch of `reconcileOnce`
(`frontend/src/lib/utils/graine/rosterReconcile.ts`). A server older than the route answers 404: the client logs
`[KEY_GROUP_READS] warn: ... each pass reads its own routes` once and remembers it for the session (no later load
asks); a delivery service older than `POST internal/mls/revoked-leaves-lists` makes social-service carry
`revokedLeaves: null` (warned in its log), so the pass asks the member route's `GET`. An older CLIENT never asks.
**Retired when** one stable has shipped with the route and both estates serve it (`GET .../key-group-reads?ids=x`
answers 200 or a per-item refusal on production and dev); 2027-02-15 is the earliest day to look. **Removal:** the
404 wording of the warn (the branch stays: it is the failed-request path every client needs) and the legacy entry.
The live-confirmation branch of `reconcileOnce` is NOT a shim and stays.

**Tests:** `key-group-reads.spec.ts` and `internal.controller.revoked-leaves-lists.spec.ts` (server; the listing
equals the member route's), `ChannelService.bootReads.test.ts`, `rosterReconcile.test.ts` (confirmation on the
live routes, with the mutation that removes it failing two tests), `mlsDeliveryApi.revokedLeaves.test.ts`.
