## Reading owed - "@tous" reaches every member at "Mentions" and nobody at "Aucune", on both phones (2026-11-26)

target: 1.10.1
reading-bucket: D
reading-also: E
reading-when: now
reading-fixtures: Mi 9T and iPhone 12 accounts, a dev community where the phone account is admin, a moderator seat and a plain-member seat
reading-procedure: Items 2-3 on the Mi 9T in a salon the account administers; PASS = a moderator's picked @tous rings the phone as a mention, the composer offers the row and the bubble draws a chip; a plain member is not offered the row and a hand-typed @tous rings nobody. Also the none case with the app force-stopped on the Mi 9T. iPhone: the French banner of a received picked mention.

_2026-12-12: Mi 9T half PASS on dev (alpha.6), [verdicts](../device-readings-1-10-1-mi9t-last.md): a moderator's picked @tous rang the phone as a mention (Mentions level, app backgrounded), a hand-typed @tous from a plain member rang nobody, and at Aucune neither the app backgrounded nor force-stopped drew a notice. Left: the iPhone French banner only._

_2026-12-12: the web side PASS on dev, see [verdicts](../device-readings-1-10-1-web-final.md): the salon composer offers the `tous` row to the moderation-grant holder only, a hand-typed @tous is plain text and the server stored the vouch only for the picked one, the recipient draws the chip. Left: the Mi 9T ring (a mention in Mentions, nobody in Aucune) and the iPhone French banner._

_2026-12-12: owner rule (b) ([decisions](../decisions/2026-12-12/readings-the-owner-counts-as-done.md)): the iPhone half keeps only the French banner of a received picked mention (iOS-native); the composer row and chip are web screens read on the Mi 9T._

_2026-12-11: triaged, see [the readings campaign](../readings-campaign-1-10-1.md); the lines above are the bucket and the procedure, the page is the index._

_2026-12-10: restored; the lead takes this reading on the bench (owner, 2026-12-10: zero readings owed; a takeable reading is done, never deleted)._

_2026-12-10: retargeted from `1.10.0` (shipped 2026-12-10)._

_2026-12-08: retargeted from `1.9.0` (shipped 2026-12-08)._

_2026-12-05: moved to 1.9.0 when 1.8.6 and 1.8.7 shipped._

_2026-12-03: moved to 1.8.6 when 1.8.5 shipped._

_2026-12-01: moved to 1.8.5 when 1.8.4 shipped._

_2026-11-28: moved to 1.8.4 when 1.8.3 shipped._

_2026-11-27: moved to 1.8.3 when 1.8.2 shipped._

**Built and tested, never run on a device** ([chat-delivery](../services/chat-delivery.md#tous---a-call-to-every-member-and-who-may-make-it-decided-2026-11-26); owner decision of 2026-11-25; charter principle 3). The decision is asserted on all three platforms against `libs/contracts/mention-decision.cases.json` (vitest and the Android JVM tests run; **the iOS extension's change is verified by reading only - its contract test is still not wired to a target**), and the server's vouching by its jest tests. What is owed is the reading below on BOTH bench phones, on a build carrying this change.

**What to read, per phone** (the phone's account at "Mentions" in the conversation, the app backgrounded; the sender on another device):

1. **A group.** A plain member PICKS the `@tous` row and sends `@tous rdv 18h`: the phone rings with the mention sound (Android: the mentions channel; iOS: time-sensitive, mention trill), and the banner reads "@tous" (never `@[everyone]`). Then `merci @tous` TYPED by hand, not picked: nothing, as for a name typed by hand.
2. **A salon, sender is a moderator.** The composer offers the `@tous` row; the message rings the phone as a mention; the bubble draws `@tous` as a chip.
3. **A salon, sender is a plain member.** The composer does NOT offer the row; typed by hand, the word is text and rings nobody.
4. **"Aucune".** Set the conversation (group, then salon) to "Aucune": a moderator's `@tous` rings nothing.

**What closes it**: items 1 to 4 pass on the Mi 9T AND the iPhone 12. A failure names the surface that did not obey (the composer offer, the server's vouching, `NotificationLevelGate`, the extension's `levelDecision`, the client's `everyoneMentionOf`).

Items 1 and 4 PASS on both phones (iPhone 12 and Mi 9T, group, 2026-11-30). Owed (LEAD): items 2 and 3 in a salon of a community the account administers, on both phones; "Aucune" with the app terminated on the Mi 9T (needs a force-stop); the French notification banner of a received picked mention on the iPhone 12. To decide: the 7 `[TAURI] Couldn't find callback id` warnings after a language-switch reload.
