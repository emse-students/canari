# The owner's decisions of 2026-12-09: one MiConnect token, the names copy in 1.10.0, the dashboard preview rule, seven new house sounds

Recorded so no question answered here is asked again. Charter principles 1 (your messages are yours),
2 (the essential is never lost), 3 (your attention is not for sale), 4 (independence) and 7 (simplicity),
[principes](../../principes.md).

1. **The MiConnect console WIDENS the existing editor token and flow; there is no second service
   account.** The owner chose this AGAINST the recommendation of a separate account and token.
   - **Accepted blast radius:** one leaked or misused secret now reaches account activation and
     (non-superuser) group membership, not only a profile, a name and a mark. The editor's token is
     also held by the correction queue and the Alumni mark paths.
   - **What the widening must still refuse**, enforced IN THE FLOW POLICY and proven by the token test
     (a `test-*.py` that USES the token and a request that must fail): a group with a superuser
     ancestry, and the console's own group.
   - Mechanism and the closed open question:
     [miconnect-console](../miconnect-console.md#the-token-and-where-it-lives), entry
     [miconnect-console-in-canari](../backlog.d/miconnect-console-in-canari.md).
2. **The native names copy learns a group's name and its renames while the app is closed, in
   `1.10.0`, under a deep review.** Today `group_names.json` is written only by the WebView, so a group
   named or renamed while the app is dead leaves a missing or stale copy and the banner falls back to
   the members' first names. The native push decrypt path writes the same sealed copy when the
   plaintext it ALREADY decrypted is a name statement frame. No key handling, no MLS state change, no
   new key material, and a name overwrites only when newer by the app's own rule. Mechanism:
   [sealed-names](../protocols/sealed-names.md#the-native-copy-learns-a-name-while-the-app-is-closed-2026-12-09),
   entry [native-names-copy-learns-renames-while-closed](../backlog.d/native-names-copy-learns-renames-while-closed.md).
3. **The dashboard salon preview rule is accepted: never a deleted or stale text, an empty line more
   often.** A salon's last-message line shows nothing rather than a text that was deleted or whose
   freshness the device cannot prove. It is described in the chat module's last-message-preview
   section of pull request 4637 (still open when this was written); this page keeps the rule so it
   outlives that pull request. Principle 1: a deleted message does not live on in a preview.
4. **Seven sounds join the "Gazouillis" family**, chosen from a listening page: mail "Trois pas",
   comment "Ti-ti-rou", payment "Le long sifflet", confirm "Pi-rou", call end "Deux descentes",
   error "L'interrogation", delivered "Pip-pip".
5. **Triggers.** A comment or a reply on my post or on my comment (a mention in a comment shares
   it); a Lydia payment I made, confirmed; a booking or a form validated; a call that connected,
   ended; an error after my own action only; an owed write finally delivered, only if the screen is
   visible. Always off in the background, and under the Bruitages setting.
6. **Silent, kept so:** a followed live starting, a Minesweeper win, likes, new posts, followers, the
   agenda.

Items 4 to 6, mechanism and the owed readings: [sounds](../frontend/sounds.md#seven-more-gazouillis-and-what-stays-silent-owner-2026-12-09).
7. **The `1.10.0` stable waits until everything in flight is ready**, the Menu and navigation redesign
   and the association settings reorganisation included, even if it slips one or two days.
8. **The fix for a notification tap that opens the tab but not the conversation (app backgrounded)
   ships in `1.10.0`, even if that delays it**; its second half, the instant open from a cold start
   with the tapped message shown at once, ships too. Entry:
   [a notification tap with the app backgrounded](../backlog.d/p2-a-notification-tap-with-the-app-backgrounded-opens-the-tab-not-the-conversation.md).
9. **The media-retention work may ship in `1.10.0` with every deletion switch off by default**; a
   switch is flipped only after a pass on dev.
10. **The cleanup rule** (owner, 2026-12-09: *"on doit toujours nettoyer (dossier, stockage,
    scratchpad si nécessaire, ram, processus...)"*): after a merge, remove the pull request's worktree
    and its local branch; delete the build outputs (`node_modules`, `target`, `dist`, `.svelte-kit`) of
    inactive worktrees; clean the scratch directory; stop the processes the session started, never
    another session's. In [CLAUDE.md](../../../CLAUDE.md) and
    [durable-rules](../durable-rules.md#release-and-ci---cicd).
11. **THE IN-APP "QUOI DE NEUF" IS AT MOST THREE ONE-LINE ITEMS** (owner: *"texte trop long, il faut mettre des limites, la c'est incomprehensible (plein de choses anecdotiques/techniques, pas de nouvelle fonctionnalite)"*). Each item is an icon and one sentence (60 characters at most, French and English), only what a member can SEE or DO that is new: no fix, nothing technical, no settings tweak. A version with no real novelty shows NO what's-new (`NO_NEWS_FOR` in `guides/index.ts` names it). `store/whats-new.txt` may be more detailed (visible fixes), and is no longer required to equal the in-app text; it stays short and plain. Mechanism: [guided-help](../frontend/guided-help.md#whats-new-in-1100). Principle 3 (attention is not for sale): a long notice is noise.
12. **The photos and videos of one send show as ONE stack in the thread ("feuilles superposees").** From
   two media sent in one gesture: the first in front, the next ones slightly offset and turned
   behind it (two sheets at most), a count pill ("4"), a tap opening the full-screen viewer on that
   batch and swiping between its items. Two separate sends stay two messages, whatever the gap: no
   time-based grouping. **A send behaves like ONE message, and a reaction applies to the whole
   group** (owner, 2026-12-09): reply, react, forward and delete target the first message of the
   send, in the thread AND in the viewer (the viewer reacts to the whole send, never to the photo on
   screen). The stack SHOWS the aggregate of every member's reactions, so a reaction an old client put
   on any member stays visible. Deleting the stack (its author, or a moderator) deletes EVERY member.
   Mechanism, edge cases and the readings owed: [media batch stack](../frontend/modules/media-batch-stack.md).
13. **The round download button on each thumbnail is removed.** Download lives in the full-screen
    viewer (per photo: it saves the photo on screen) and in the long-press menu (the hover menu on a
    desktop) of the media.
