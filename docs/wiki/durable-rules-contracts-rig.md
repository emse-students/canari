# Contracts the compiler does not check - the cross-client test rig

The cross-client harness drives real browsers and phones to produce verdicts about the product. Its own failures look exactly like product failures, so each rule here is about making a verdict mean what its row says. Read this before you write or change a runner, a gesture or a row in the harness, and before you believe a FAIL.

## Where the code is

- `tools/cross-client-harness/README.md` - how to operate the rig.
- `tools/cross-client-harness/chat.mjs` - `parkConversation`, `leaveConversation`, `openConversation`, `countMessage`, `sample`, `PANE_STATE`.
- `tools/cross-client-harness/cdp.mjs` - `clickAtPoint`.
- `tools/cross-client-harness/accounts.mjs` (`subjectFor`) and `identity.mjs`.
- `tools/cross-client-harness/phone-ios.mjs` (`killAdbServer`) and `estate.mjs`.
- `tools/cross-client-harness/bundle.mjs`, `frontend/scripts/check-bundle-consistency.mjs`, `frontend/scripts/source-stamp.mjs` - build provenance.

## Rules

### Identity and provenance

- **Identify a subject by the key the system decides by (the account's OIDC subject), never by a name a human reads.** Because a display name is not a login is not a subject, and only the last appears in a `WHERE` clause or a token; a grant matched by display name once hit an unrelated person's rows. Where a rig or script must name a human, the identifier lives in the account record next to the login (`subjectFor` in `accounts.mjs`), and `bun identity.mjs` answers "who is this client" from the token, not the screen.
- **A coupling proves causation only if the thing you moved is the thing you named.** Because a perfect grant-appears, answer-moves coupling was filed as a rig-wide P1 when the grant had landed on the client's own user.
- **A claim that invalidates a whole body of work earns more scrutiny than one that does not.** Because its cost if wrong is the largest.
- **A rule ships in the same commit as the repair that taught it.** Because a mistake already caught and fixed but left as a story is available to be made again.
- **When a chain of equalities is used as provenance, name its end: the build artefact carries a content hash of its source inputs, and the preflight refuses when the build id or the hash disagrees.** Because "client equals deployment" and "deployment equals itself" say nothing about deployment equals source; an artefact consistent with itself may be a faithful copy of the wrong tree. Use a content hash, not an mtime, since a checkout changes mtimes without changing a byte. Enforced by: `frontend/scripts/source-stamp.mjs`, read by `bundle.mjs` and `results.mjs`.
- **Nothing may move the working tree while a build is running (no `git switch` against a background build).** Because a build reads the tree for its whole duration and an overlapping branch change yields an artefact missing source.

### Preconditions belong to the gesture

- **A precondition that every caller must remember will be forgotten by one: put it inside the gesture that needs it, asked as a question about the DOM, not about a device kind.** Because `openConversation` assumed a conversation list that a narrow layout does not render, and a caller swallowed the timeout and measured a stale pane.
- **Park through something that answers, and record the answer: use `leaveConversation`, which routes away, verifies `PANE_STATE === 'nothing'` and returns `routed away`, `left` or `already outside a conversation`, and put that answer in the row's JSON.** Because a `history.pushState` plus synthetic `popstate` changes the URL without closing the pane, so the browser kept reading the DM and a read from any owner device cancels the phone's notification; the tell was a row failing differently each run. Park every owner browser, not one, and reopen through `ensureChat` first, since a verified park lands on `/dashboard` where no conversation row is listed. See [testing-methodology](testing-methodology.md#a-park-that-never-parked-anything-and-the-five-rows-that-rested-on-it).
- **A synthetic pointer never leaves where it was put, so a hover is a state: every click goes through `clickAtPoint`, which parks the pointer, and picking up a client establishes the pointer precondition instead of assuming it.** Because `AppSidebar` expands on `onmouseenter` and dims the page, so a resting pointer makes every hit test resolve to a nav link and the conversation list looks broken; a duplicated gesture does not inherit the fix its original received, and a run killed mid-gesture leaves a pointer no click site can undo.
- **A cut that leaves the connection already open is not a cut: ask what the subject was using before the state, not what the state is called.** Because on the local estate the phone talks over `adb reverse`, and `adb reverse --remove` closes the listener while the open socket keeps carrying data; only `adb kill-server` closes it. `killAdbServer` in `phone-ios.mjs` tabulates the gestures against what each leaves established.

### Reading what the pane says

- **A message count read from a rendered pane is evidence only when the pane is at the bottom.** Because `ChatArea` keeps a sliding render window, so a transcript scrolled up does not contain the newest messages. Zero has four readings: no pane, no message, the wrong conversation, or the pane is scrolled up. `sample` carries `fromBottomPx` so a verdict can tell. When something does not work, look at the screen.

## See also

- [testing-methodology](testing-methodology.md), [cross-client-campaign](cross-client-campaign.md), [harness README](../../tools/cross-client-harness/README.md).
