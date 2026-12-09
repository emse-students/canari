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
11. **The glass header of the phone conversations is back** (principle 7, simplicity: the phone
   header has one shape again, the same one iOS and Android drew until 1.9.1). *"Je ne veux pas
   revenir sur le style verre, je veux revenir au style verre que tu viens de retirer sur les
   conversations mobiles."* Pull request 4620 had replaced the three floating glass pieces by an
   opaque in-flow bar; that half is reverted (the glass layer, the native twins, the
   `--chat-header-height` reserve, `chatChromeBarsGlass.test.ts`). The tab bar reserve of the same
   pull request stays. The website keeps its classic header.
12. **The Mail tab shows the common Canari header again, with a smaller title** (principle 7,
   homogeneity with the other tabs). *"L'en-tete commun oui, mais le titre 'Boite de reception' en
   enorme va devoir retrecir et changer du coup. Prends exemple sur les autres onglets, on veut
   quelque chose qui ne jure pas avec le reste."* `hidesPhoneHeader` is gone; the list title takes
   the section-title style of Discussions and Communautes (`text-base font-bold`, truncating), on
   phone and desktop, not the display face at 28 px.
   Same item, the desktop layout: *"L'espace entre les sections de l'onglet mail n'est pas le meme
   partout : il doit etre le meme que partout dans l'app."* The folder and list cards, both
   `.sidebar-panel`, were 0.375rem apart where every other pair is 0.75rem; `.sidebar-panel +
   .sidebar-panel` now carries the missing half (`mailPanelGutters.test.ts`).
13. **Owner's graphic precisions, 2026-12-09.** (a) The glass name pill (avatar and name) HUGS ITS
   CONTENT, never stretched across the free width (*"on etire pas tout du long, ce n'est vraiment
   pas beau"*); it grows only up to the space between back and menu, then the full name ends with an
   ellipsis; DMs and groups alike. (b) The Mail folder title under the common header has the SAME
   section-title style, size and placement as the other tabs, no big title. (c) The Mail desktop
   columns stay SEPARATE CARDS with the same gap between all columns and the same top and bottom
   insets as Discussions and Communautes.
14. **The Mail tab is aligned on Discussions** (principle 7, simplicity and homogeneity; owner:
    *"bien que ce soit deux choses differentes, on pourrait homogeneiser l'onglet mail sur les
    discussions, avec les memes tailles de photo, la meme hauteur pour chaque conversation"*).
    (a) A mail row has a Discussions row's geometry (`h-18`, `px-3`, the 56 px avatar, `text-sm`):
    line 1 the sender(s) and the time (the thread count stays after the subject), line 2 the
    subject in the main colour then " · " and the preview in the muted colour, one line with one
    ellipsis, the clip at its end. (b) No separator between rows. (c) Create is the "+" at the right
    of the search field, as Discussions (label "Ecrire un mail"); the floating button is gone on
    phones, and the desktop folder column's button is gone too (it would duplicate the "+").
15. **The phone composer lines up with the glass header** (owner, 2026-12-09): the left margin before
    the "+" and the right margin after Send equal the side inset of the header's back and menu
    pieces, ONE token (`--chat-side-inset`, `ChatHeader` and `ChatComposer`, guarded in
    `chatChromeBarsGlass.test.ts`). The composer's bottom margin is unchanged.

16. **A mail row's photo stays when it is hovered or selected** (owner, 2026-12-09, *"l'image
    disparait"*): on desktop hover the photo goes to reduced opacity and a check appears over it,
    also reduced, inviting the click; selected, the photo stays at reduced opacity under a
    full-opacity check; with a selection active every row shows the faint check. Touch is
    unchanged (long press). Opacity utilities only (`MailRow`, guarded in `MailRow.svelte.test.ts`).
17. **The selection bar is one short row** (owner, 2026-12-09, desktop and phone): "1 sélectionné"
    wrapped on two lines under the row of icons. The bar is now close (x), the count on ONE line
    (`whitespace-nowrap`, truncated if ever needed), then Archive and Delete as icons and "...";
    "Tout sélectionner", "Marquer lu / non lu", "Déplacer" and the rest are in the "..." menu
    (`MailActionBar`, `mailSelectionMenu.ts`, tested in `MailRow.svelte.test.ts`). The open thread's
    bar keeps its read toggle.
18. **The phone header has one icon rule** (owner, 2026-12-09): every tab shows the same global set,
    the bell, the launcher grid and the avatar; tab actions live in the tab's own row ("+" and the
    search of Mail, Discussions). The home feed has no row, so it adds "+" and the magnifier to the
    header (another PR removes the Fil search row). The set is ONE function,
    `phoneHeaderControls(pathname)`, rendered by `MobileHeader`; no page adds markup to it.
19. **Mail on desktop keeps the big "Écrire un mail" button** atop the folder column (owner,
    2026-12-09, overriding the "+ everywhere" of item 14 for desktop): the "+" beside the search is
    for phones only (`MailList` `onCompose` is omitted when wide). Item 14(c)'s desktop sentence is
    reversed by this.
