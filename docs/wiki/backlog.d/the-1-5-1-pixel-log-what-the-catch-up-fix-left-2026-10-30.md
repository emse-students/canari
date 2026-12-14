## The 1.5.1 Pixel log - what the catch-up fix left (2026-10-30)

target: 1.10.3

_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.9.1; 1.10.0 holds in-flight work only)._

One production log of the owner's Pixel on `1.5.1` (cold start, network loss, backgrounding). Of the
lines the catch-up fix did not cover, three are settled since (batch 17, 2026-11-12, read in the
code): `playWhileVisible play() refused AbortError` is classified by `name` and the page's own facts
(`playWhileVisible.ts`, 2026-11-10); `pauseSocket: native disconnect failed` is answered by the frame
accepted before the refusal (`TauriMlsService.ts`, `pausePlatformSocket`, the Mi 9T sign-out reading
of 2026-11-08); `[QUEUE] delivery ... arrived twice` had one cause fixed (single-flight pulls,
2026-11-04, [chat](../frontend/modules/chat.md#one-pull-at-a-time-and-the-one-asked-meanwhile-is-owed-2026-11-04))
and its re-read is a row of the verification table. The boot restore's refusals are gone, read on both phones and the web,
[the last reading](../device-verification.md#the-web-readings-of-2026-12-07-190-alpha7-the-chain-lesson-under-the-gesture-chooser-tab-4-on-one-account).

**What is left: P2 - `derived_inert` after salon sends, 48 lines.** The Svelte 5 teardown race
([architecture](../frontend/architecture.md)) reached from the salon send path: a `$derived` read
after its owner was destroyed. Owed: name the component whose effect outlives the send - the stack
of the first `derived_inert` read on a build with the console kept - then fix that effect's
teardown, with a test that sends and unmounts. **1.10.1 logs (2026-12-14): 9 lines and the audit line never appeared; the audit now observes the in-app log wrapper itself (#4691 wrapped a second time), so the NEXT log carries the reading frames.**
**Not reproduced on the web (2026-11-12, dev `1.6.11-alpha.1`):** the W1 rig profile sent three
messages in a community salon on desktop Chrome, and three more under mobile emulation (412x915,
touch, after a reload) before going back to the list, the console kept with stack traces: no
`derived_inert`, no other warning or error. The Pixel's lines came from the Android WebView, so
the next reading is on the Mi 9T, at `alpha.2`.

**Seen again on the web, and it is NOT the teardown race (owner web log `1.8.3`, Firefox,
2026-11-27).** Seven `derived_inert` lines, in pairs, each on OPENING a view: a conversation
(13:08:47, after its stored page was drawn; 15:23:26, "Mes notes"), a profile (14:28:55, with its
parrainage and follow-status reads) and once after a read mark (16:18:44). Svelte 5.59.1 says it in
`execute_derived` (`reactivity/deriveds.js`) only when `is_destroying_effect` is FALSE and the
derived's parent effect is `DESTROYED` or `INERT` - so it is not a read inside a teardown, which the
[architecture](../frontend/architecture.md) pattern (a teardown reads only locals) closes and which
Svelte does not warn about. It is a derived owned by a block that is going out (`INERT`: an outro
transition still running) or gone, read from OUTSIDE that block afterwards - an async continuation, a
callback or a parent reading a child's derived. The in-app log keeps no stack, so the component is
not named. **Owed:** one reading in a browser with the console's stack (open a conversation, then a
profile, on a build with the dev warnings), then the fix where it reads - most likely a value
captured before an `await` and read after the block it belongs to has gone.

