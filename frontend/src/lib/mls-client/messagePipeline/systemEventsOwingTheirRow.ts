/**
 * THE SYSTEM EVENTS THAT KEEP THEIR ROW OWED THROUGH THEIR DISPATCH (rows before ratchet, review of
 * #3851): each writes a row - an edit, a deletion - and its path awaits the store and nothing else:
 * never a checkpoint, never the network (read 2026-11-19: `applyEdit`, `applyDeletion` and what they
 * call). AN ALLOWLIST, NOT A DENYLIST: every other event settles its mark BEFORE its dispatch,
 * because one may drop the group's state (`memberRemoved`, `groupDeleted` await a checkpoint, which
 * waits for every owed row) or wait on the network (a notice resolves display names) - and an event
 * added later is safe by default. Adding one here means reading its whole path for a checkpoint AND
 * for a request first: while a mark stands, every checkpoint waits, and a checkpoint's closed gate
 * holds every inbound decrypt behind it.
 *
 * THE ARCHIVE WALK STARTS FROM THIS LIST AND GOES FURTHER (2026-12-06, `REPLAY_EVENTS_UNDER_THE_MARK`
 * in `history.ts`): its replay of a notice, a nickname, an invitation and a bundle awaits no request
 * (names drawn from what is held, the bundle's windows read before the page's mark), so every event
 * it handles is applied while the page's row mark stands. The live handler's notices still resolve
 * names over the network, and `memberRemoved` and `groupDeleted` await a checkpoint here.
 *
 * `history_bundle` IS NOT ON IT (second review of #3851): its messages are written only after HTTP
 * lookups (`dropOwnExcludedMessages` reads the group's withheld windows and exclusions over HTTP;
 * the author proofs are checked against local keys only), so a hung request would have held every
 * checkpoint and every decrypt. Its mark settles before the dispatch; what a kill between an export and its rows'
 * write costs is said in docs/wiki/frontend/modules/chat-rows-before-ratchet.md.
 */
export const SYSTEM_EVENTS_OWING_THEIR_ROW: ReadonlySet<string> = new Set([
  'edit_message',
  'delete_message',
  // The legacy reaction removal, REPLAY ONLY (the live branch is gone; the replay one goes with its
  // shim on 2027-02-14, docs/wiki/legacy-compatibility.md): the replay's reaction merge awaits the
  // store and nothing else, so a checkpoint must not land inside it.
  'remove_reaction',
]);
