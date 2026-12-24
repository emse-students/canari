# Testing methodology: reaching the thing under test, and the state a check needs

Part of [testing-methodology](testing-methodology.md). Rules 5, 5b, 6, 7, 8, 9 and 41.

## Rule 5. Resolve a target by identity, never by geometry; the device is part of the identity

A selector, a coordinate and an adb serial ask the same question (WHICH one) at three scales.

- **Selectors.** Name an element from the component source, not from what the markup ought to be. Scope a
  selector shared by two surfaces (`.chat-composer-editor` exists on the social feed too: use
  `.chat-composer-footer .chat-composer-editor`). An `aria-label` never outranks visible text; a
  document-wide text match hits the first hidden row.
- **Devices.** With two adb transports attached (USB and TCP) every call needs `-s <serial>`, resolved
  from `adb devices`, never hard-coded. `/json/list` is not creation order: identify a CDP target by what
  it contains.
- **A reader scoped to a surface answers `0` when the surface is absent, and `0` is what a lost message
  looks like.** `countMessage` reads the message pane; the phone is single-pane and shows the LIST after a
  reload. Any reader of a conversation ESTABLISHES it first (`ensureConversation`, a no-op when already
  open); `openConversation` hunts a sidebar that no longer exists on the phone once a conversation is open.
- **An anchor is a claim about the product, and it expires.** `PANE` located the conversation as the
  composer's nearest `<section>`; an admin-only salon replaced the composer with the reason, the pane read
  `null` and COMM-7 failed on a client that could read fine. A conversation is where messages are
  DISPLAYED, writing is a permission: anchored on `.chat-messages-scroll`. When a check locates X through
  Y it asserts Y is present whenever X is; re-read that when the product grows a state where it is false.

### A click is proven by the event, never by the geometry around it

TYPE-5 failed about one run in ten: a hit test BEFORE the dispatch and a screen read AFTER it describe
moments the click did not happen. `realClick` arms a capture-phase listener before dispatching and returns
what actually received the click (it named a status banner shifting the layout 29 px between the hit test
and the dispatch, an application defect). Verify the effect asked for, not the conditions asked under; then
establish the precondition properly: `awaitAppSettled` waits for a STATE (no status strip, `main` at the
same offset for three consecutive reads), never a duration, and lives in `chat.mjs` for every check.

- **A helper that computes its own coordinates inherits none of that.** `clickBubbleAction` grew its own
  dispatch (FWD passed 4 of 5): no hit test, no recorder. A second implementation of a shared primitive is
  a second place for the rule to be un-learnt: extend the primitive. A miss now accuses at the click
  (`"Transferer" action moved before the click: nothing clickable at the point`).
- **Two identical samples are not a proof of rest.** `stableCentreOf` (120 ms polls, two equal rounded
  centres) is satisfied by an entry animation before it paints and after it ends. The delete button was
  clicked at `dy=24`, exactly `Modal.svelte`'s `in:fly y:24`, landing on the footer. The repair is a proof:
  `IS_MOVING_FN` asks the page whether the element or ANY ancestor is under an animation that will end
  (`getAnimations()` covers CSS animations, transitions and Svelte transitions; `pending` counts as moving;
  infinite animations are skipped, a spinner never settles).
- **Closing the window is not closing the hole.** Check and click are two socket messages, so a verified
  point is stale by construction; fewer round trips shrink exposure (`maxTouchPoints` cached per
  connection) but only the absence of motion is safe. Never use `element.click()`: it skips hit-testing,
  hover and touch.
- **The proof must reach every helper that computes its own point** (hovered action row, emoji picker,
  the phone's action sheet). `stablePoint` is `stableCentreOf` for a caller-computed point; its polling set
  is the lesson: "not there yet", "covered by something" and "still moving" are one animation at three
  moments, all polled, only an exhausted budget fails. `tapSheetIcon` read a sliding sheet once, no retry.
  **A discriminator that can no longer take two values is not a discriminator**: remove the "was the target
  animating" report the new code cannot answer.
- **The phone's soft keyboard makes coordinates lie.** Focusing a field shrinks the VISUAL viewport while
  `getBoundingClientRect` keeps the LAYOUT height, so a hit test at the centre rejects a control plainly on
  screen (MUT-18 Save: `realClick` missed, `activate` reported `no element to activate`). `saveOpenEdit`
  clicks by DOM, which is safe because only one message can be in edit mode (state the uniqueness argument
  at every site that skips the hit test). It became the desktop path too: `stableCentreOf` raced the edit
  form's CSS transition to buy a hit test it did not need. When a coordinate buys nothing it still costs a
  race. An obstacle attributed to the environment (MUT-18 "A1 off adb") is checked before it is believed;
  the real obstacle was a missing helper.

### The tab is part of the device's identity

`client(port, match)` used `targets.find(url.includes(match))`: the FIRST matching tab is a position, not
an identity. W2 carried seven `canari-emse.fr` tabs; a probe read 6 console lines from one while the MLS
snapshot counter advanced 17 times in the others. **A second tab of the app is another device wearing the
same name** (same profile and IndexedDB, own gateway socket and counters). Consequences: `MSG-9` INVALID
("the receiver never went offline": `cutHard` closes one socket, the user stays present through the other
six), and `[MLS] Skipping stale MLS state write (vN <= stored vM)` is the write-if-newer guard in `hex.ts`
working against several MLS clients on one IndexedDB key (nothing is lost; a clean single-tab boot takes
exactly one snapshot; it earns NO forgiveness rule: seen on an unambiguous browser it is a finding).

The fix is at the seam: `client()` REFUSES an ambiguous browser, naming count and paths; `{ allowMany: true }`
is the opt-in for a sibling opened on purpose; `onetab.mjs` repairs (`--dry` exits non-zero so a preflight
cannot ignore it). The origin of the extra tabs was never established (a force-kill plus `startBrowser`
restores nothing), which is why the fix is a refusal: **a precondition worth having is one the rig
ENFORCES, not one it trusts every caller to preserve.**

`results.ndjson` is append-only over the whole campaign (GRP-4 alone holds 61 PASS, 12 PASS-DIRTY, 9 FAIL,
1 ERROR, each true of some moment): **a tally keyed on a check id counts history, not a pass.** "Did the row
pass five times" must key on five identified RUNS, over one build, with the rule set fixed (`run.mjs` uses
`all().filter((r) => r.at >= startedAt)`). Nothing in the ledger is ever deleted; an aborted attempt is
evidence.

## Rule 5b. The Vite dev server is a different origin, so a tab on it is a new device

`bun run dev` serves on `http://localhost:1420` and proxies `/api` to the local estate
(`CANARI_LOCAL_API_PORT`, default `8081`). Cookies ignore the port, so the HttpOnly refresh cookie
authenticates the tab, but `localStorage` and IndexedDB are keyed by origin INCLUDING the port: no MLS
device key, so the tab draws the PIN gate and answering it would ENROL a device on the estate. A dev-server
tab is free only for surfaces that render before the gate (open it with a `void`-ed `window.open`, CDP
cannot serialise the returned `Window`). Where the behaviour can be pinned by mounting the real component,
do that: `mount()` from `svelte` with `conditions: ['browser']` (already in `vitest.config.ts`). Trap:
happy-dom REJECTS an animation's `finished` promise when Svelte cancels an interrupted transition, raising
an unhandled `AbortError` (exit 1); claim it by wrapping `Element.prototype.animate` in the suite, never by
waiting the transition out.

## Rule 6. A matcher tests one spelling, and one written from the success wording only reports success

- When a mechanism leaves no trace, a stale matcher is the first suspicion: grep for every word the
  mechanism could have used. Only an absent whole vocabulary says something about the app. Its mirror: two
  lines that no longer exist in the codebase appearing in a run mean the client is on an old build.
- **A watch matching the success wording reports only success.** The MSG x5 filter alternated
  `server (clean|NOT)`, case-sensitive; the runner prints `server clean` and `SERVER NOT CLEAN - run
  srvlog.mjs --since ...`, so the dirty window (`frontend-ssr NOT CLEAN, unexplained=9`) was never shown.
  Enumerate the terminal states first, then write the pattern over all of them; if you cannot, widen. Ask
  what the filter would emit had the watched thing crashed at that instant; if "nothing", it is not a
  monitor.

## Rule 7. A check establishes its own precondition; what establishes it belongs in the shared layer

- A kill, a reboot, a radio cycle and `install -r` all re-lock the PIN: a precondition found by one check
  goes into the shared setup. **The setup is itself subject to the rule:** a repair is a transition, so one
  repair can produce the state another exists to fix (`unknown` then `LOCKED`, once each, left a fresh phone
  `LOCKED -> unlock -> unknown on /posts` and refused a healthy client). Repairs iterate to a fixed point
  bounded on PASSES, and an exhausted bound prints the TRAIL (`LOCKED -> unknown -> LOCKED` and
  `unknown -> unknown` end alike and want opposite fixes).
- **The setup is a precondition of EVERY script, not an opening ceremony.** A phase exists to be re-run from
  a defined state. MSG-5 left the "Ajouter un canal" dialog open and four later checks died in `ensureChat`
  accusing a working app: **an overlay is invisible to every readiness probe and swallows the first click**,
  so it is part of "ready", repaired loudly. A job whose clients cannot be brought to a known state is
  `BLOCKED` (no verdict at all), never run.
- **"While X, not Y" is worth nothing until X is a fact the system agrees with.** TYPE-4 set
  `Network.emulateNetworkConditions({offline:true})`, which fails NEW requests and leaves an ESTABLISHED
  WebSocket open, so the peer was never offline. `cutHard` closes the socket, `awaitOffline` waits for the
  gateway's presence key to go, and a peer that never goes offline is **INVALID, never FAIL** ("the app is
  wrong" versus "I did not manage to ask"). A fact learnt at a diagnosis's cost goes to the shared layer
  (`cut()` vs `cutHard()`), not into one file's header.
- Smaller faults: `type.mjs` computed five verdicts and read no console (a rule enforced by remembering to
  write it is not enforced). **`Page.captureScreenshot` drops the CSS `:hover` state**: a probe read the
  toolbar visible while the PNG held a uniform `#121212`; an empty picture is not proof of absence nor a
  computed style proof of visibility, so drive the component into a state it holds itself ($state popover)
  and photograph that, or say it is not a photograph. **A syntax check is not a runtime check**: a backtick
  in a comment inside an evaluated template literal closed it, `node --check` passed, every run threw
  `ReferenceError`; run the edit. **A precondition with two legitimate landings is not written as one:**
  `synboot.mjs` waited for the PIN modal, but with "Rester connecte" none appears, so it burned 30 s and then
  reported "ready in 2 ms"; race the landings and let the answer say which. **A precondition the product
  cannot reach is a fabrication:** MUT-15 rewound `history_last_stream_id`, re-offering a ciphertext whose
  MLS generation was already consumed (a state forward secrecy forbids), and read MLS's correct refusal as a
  defect; the device is now cut with `setOffline` BEFORE the peer pins. Name the user actions producing the
  state; if none, the check measures its own construction.

## Rule 8. When the break is not invertible, the teardown restores a property, never a snapshot

Rewinding a sender cannot be undone by any snapshot (the peer consumed generations off the fork: no
snapshot is both legitimate and ahead). Assert the invariant the next run needs (`ensureDeliverable`) on
EVERY exit path.

- **A fixture exists before the surface that reads it, and cleanup goes in a `finally`.** MUT-12 seeded
  `canari_recent_emojis` after `sendText`, but `MessageBubble.svelte` mounts `MessageEmojiPicker` with the
  bubble. The DM leg threw before its cleanup and left the seed that made the channel leg PASS: one leg
  failing honestly, the other green on litter. `clickReactionEmoji` now names what the row offers
  (`offeredEmojis`) because "no quick-reaction on the row" fits both "picker never opened" and "wrong list".
- **Debris talks on every later run.** READ-10 left a `removed` conversation (a fact about what the owner was
  told, surviving every reconciliation), narrated on every load; its own verdict came back PASS-DIRTY on a
  line its earlier runs wrote. Undo a fixture through the product's own exit (turning teardown into
  coverage), and ask of every leftover what LINE it will say next run: litter that speaks teaches readers to
  skip lines.

## Rule 9. A check that repairs the client must wait for its own repair

The in-run preflight sends a client parked on `/communities` to `/chat` by document navigation; the
gateway-presence check sampled once, immediately, and MSG-6/7 was BLOCKED five passes of five. Measured:
OFFLINE at 4.9 s and 7.8 s, ONLINE at 10.8 s. A navigation destroys the socket with the document, so the
read answers about the harness's own action. Poll to a 25 s deadline and print the last attempt. Rule 7 is
a precondition never established; this is one established and read before the system finished responding.
Anything you did to the client is a transition: give it the deadline you would give the app's own.

## Rule 41. An undriven device is a participant

GRP-4's evictions were committed by a fleet device the run never drove (the preflight said `note FLEET: 1
device(s) online that this run does not drive` every run); the inviter's silent console was read as "the log
line must not carry the group id", and it did. A device holding a leaf commits on its own timers: the
population under test is every device ONLINE for the accounts in play, and the FLEET note is evidence. A
client's silence is evidence only once the line expected is confirmed to carry the field filtered on.
