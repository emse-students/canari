## Reading owed - P2 - a group joined by Welcome, opened while another conversation was showing, renders a full transcript

target: 1.10.1
reading-bucket: C
reading-when: now
reading-fixtures: W1, W2, W4 seats on dev
reading-procedure: Park W2 on its DM with W4; W1 adds W2 to a group and sends 2 messages; the rig then opens the group in W2; PASS = [ADD_MSG] Batch ... selected=true and renderedParagraphs 2 within 20 s, no reload, 3 of 3 (replay OFF-2 and TOK-3 this way). FAIL = renderedParagraphs 0.

_2026-12-11: triaged, see [the readings campaign](../readings-campaign-1-10-1.md); the lines above are the bucket and the procedure, the page is the index._

_2026-12-10: restored; the lead takes this reading on the bench (owner, 2026-12-10: zero readings owed; a takeable reading is done, never deleted)._

_2026-12-10: retargeted from `1.10.0` (shipped 2026-12-10)._

_2026-12-08: retargeted from `1.9.0` (shipped 2026-12-08)._

_2026-12-05: moved to 1.9.0 when 1.8.6 and 1.8.7 shipped._

Found by TOK-3 and reproduced by OFF-2 on `1.5.0-alpha.2` (2026-10-27): W2 is added to a group by W1's commit while W2 shows another conversation (its DM with W4). The Welcome is processed, both following messages are decrypted and added (`[ADD_MSG] Batch into "<group>": 1 added, 0 upgraded, selected=true`), and the rig then opens the group. Its pane carries the right heading and the composer, and **no message at all** for 20 s: `renderedParagraphs: 0`, the last marker visible only in the sidebar preview. A reload renders both. With W2 parked on that DM before the row, OFF-2 missed both times (16:31Z and the run after it); in the three runs where W2 was last on a deleted group instead, it rendered. Evidence: the rig ledger, OFF-2 at `2026-10-27T16:31:47Z` (pane outline in the miss line), its screenshot under `STATE_DIR/logs/shots/`, and W2's console beside it. **Owed:** the cause in the client's selected-conversation state across a Welcome; then OFF-2 and TOK-3 replayed with W2 parked on another conversation.

_2026-12-02 to 12-04: **the cause is found and fixed (#2618, 2026-10-28), and the replay is what is owed.** It was not the Welcome path: a DM header's presence effect read the `contactName` prop in its TEARDOWN, which Svelte runs against stale values, so `ChatArea`'s `currentConvo` derived kept the DM's dependencies and later messages reached the map but never the pane ([architecture](../frontend/architecture.md#a-teardown-sees-the-values-its-effect-saw-and-a-derived-read-there-keeps-them-2026-10-27); `ChatArea.leaveDirect.svelte.test.ts` is red without the fix). OFF-2 now reads PASS on dev (rig mended: standing bystanders, a verified pick, the classifier taught the benign families of a reload, a group mint and a Welcome). **Still owed, the only thing keeping this entry:** the row replayed with W2 PARKED ON ITS DM with W4, which `settle.mjs` does not do and which is the original miss's precondition._

**Procedure for the lead (2026-12-10: the bench, the web and dev).**

1. On dev with the cross-client rig: W2 is PARKED on its DM with W4 (selected, open), which `settle.mjs` does not do; W1 then adds W2 to a group and sends two messages.
2. W2 receives the Welcome while still showing the DM; then the rig opens the group in W2's pane.
3. Read the pane outline and the console: `[ADD_MSG] Batch into "<group>": ... selected=true` and `renderedParagraphs` for the group.
4. PASS: both messages rendered in the pane (`renderedParagraphs` 2) within 20 s with no reload, three runs in three; replay OFF-2 and TOK-3 that way. FAIL: `renderedParagraphs: 0` after 20 s.
