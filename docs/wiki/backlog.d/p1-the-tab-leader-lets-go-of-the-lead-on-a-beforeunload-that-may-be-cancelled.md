## P1 - the leader tab gives up the lead on a `beforeunload` that may be cancelled, and keeps running as a follower that thinks it left

target: 1.8.4

Found in the review of #4223 (2026-11-29). `tabLeader.ts` releases the leader's Web Lock on
`beforeunload` (`holdLeaderLockUntilUnload`, ~line 264: `decide('follower')`, `releasedForUnload`)
and, on the localStorage path (~line 1175), announces `leader_closing`, clears `LEADER_KEY` and the
heartbeat, and stops its intervals. Both read the event as a departure that cannot be taken back.
It can be: `navigation/unsavedChanges.ts` cancels an unload through SvelteKit's `nav.cancel` (which
prevents the `beforeunload`), the map editor (`routes/admin/carte/[id]/+page.svelte`) and the space
editor prompt, and a `mailto:` or `tel:` link fires the event without the page going anywhere.

After a cancelled unload, the page that led keeps running, now a `follower` with no queued request
for the lock. Another tab may take the lead, or no tab leads at all (a single tab: nobody holds the
socket nor the MLS state's write right) until a reload. `persistCheckpoint` refuses this tab's writes
(`leaderLockReleasedForUnload`), so its in-memory advance since the last checkpoint is lost to a
kill.

**Owed:** release the lead on the departure that cannot be cancelled (`pagehide` without
`persisted`), or keep the `beforeunload` release and re-queue for the lock on the first proof that the
page stayed - the same events `utils/pageUnload.ts` lifts on: a pointer or a key, the page becoming
visible, a bfcache `pageshow`. Neither a prevented event (a prompt answered "Leave" leaves with it set)
nor an answer to a request started since (the old document runs until the new one commits) is such a
proof. Tests: a cancelled `beforeunload` on a sole tab, then input, makes it leader again; a prevented
`beforeunload` followed by `pagehide` stays released. See [chat](../frontend/modules/chat.md) for the election and
[offline](../frontend/offline-and-weak-network.md#a-request-the-page-cancelled-by-leaving-is-not-a-transport-failure-2026-11-28)
for the proofs.
