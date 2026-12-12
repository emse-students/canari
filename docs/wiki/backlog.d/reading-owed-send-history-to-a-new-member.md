## P2 - Reading owed - a granted history reaches the Mi 9T, and a dated grant cuts at its date (owner, 2026-11-25)

target: 1.10.1
reading-bucket: C
reading-also: D
reading-when: now
reading-fixtures: Mi 9T on the peer account as a second device; a dev group holding messages older than the chosen date
reading-procedure: Step 4: in a dev group holding messages from before a chosen day, grant "Depuis une date" (day granularity) with that day; PASS = only messages from that day on arrive. Step 6: Mi 9T as the peer second device; PASS = logs carry [HISTORY_GRANT] asking, answering from, "a granted answer: our arrival span lifted", never REFUSED.

_2026-12-12: step 4 (a dated grant) closed under owner rule (a) ([decisions](../decisions/2026-12-12/readings-the-owner-counts-as-done.md)): it needs a group holding messages older than the chosen day AND a newly added member on a second seat, more than 15 minutes of fixtures on five shared accounts ([verdicts](../device-readings-1-10-1-web-final.md)). Left: step 6, the Mi 9T as the newcomer's second device._

_2026-12-11: web steps 1, 2, 3 and 5 PASS on dev `1.10.1-alpha.4` ([verdicts](../device-readings-1-10-1-web-b3.md)); narrowed to step 4 (a date, needs messages older than the chosen day) and step 6 (the Mi 9T)._

_2026-12-11: triaged, see [the readings campaign](../readings-campaign-1-10-1.md); the lines above are the bucket and the procedure, the page is the index._

_2026-12-10: retargeted from `1.10.0` (shipped 2026-12-10)._

_2026-12-08: retargeted from `1.9.0` (shipped 2026-12-08)._

_2026-12-05: moved to 1.9.1 when 1.9.0 was cut to a weekly size (owner, 2026-12-05)._

_2026-12-03: moved to 1.8.6 when 1.8.5 shipped._

_2026-12-01: moved to 1.8.5 when 1.8.4 shipped._

_2026-11-28: moved to 1.8.4 when 1.8.3 shipped._

**Built, covered by unit tests, never read across two devices** ([history-reconciliation](../protocols/history-reconciliation.md#a-member-may-send-their-history-to-a-newcomer-owner-2026-11-25); owner decision of 2026-11-25, item 5, [decisions](../decisions/owner-decisions-of-2026-11-25.md); charter principle 1). The cross-client rig drives only a DEPLOYED build, so it reads this once a pre-release carrying it serves dev.

**Precondition:** the button shows only while the served `minClientVersion` is at or above `1.8.3-alpha.1` (`HISTORY_GRANT_NOTICE_FIRST_VERSION`, principle 1 - [the floor](../protocols/history-reconciliation.md#a-member-may-send-their-history-to-a-newcomer-owner-2026-11-25)), so read it on dev once dev's floor is `1.8.3-alpha.1` (a pre-release orders below its stable: a dev floor of `1.8.3` would lock out the 1.8.3 alphas and never draw the button for them, so the floor accepts `x.y.z-alpha.N`; production keeps `1.8.3`); below it, step 2 reads "no button".

**What to read** (dev, two browser contexts, W1 `owner` and W2 `peer`; then once on a phone as the newcomer):

1. **The default holds.** W1 creates a private group alone or with a third member, sends five messages over a few minutes, then adds `peer`. W2 opens the group: the five messages are NOT there, only what follows the addition.
2. **The button.** On W1, under "owner a ajouté peer au groupe", "Envoyer l'historique des messages" shows; it does not show on W2 (the viewer is the added person), nor in a 1:1, a salon or "Mes notes".
3. **The grant.** W1 presses it, picks "Tout l'historique", sends. Both W1 and W2 draw "owner a envoyé à peer l'historique des messages échangés depuis le début" with its "En savoir plus". Within seconds W2 holds the five messages, in place and once each. The logs carry `[HISTORY_GRANT] ... asking`, `[HISTORY_GRANT] ... answering from`, and `[HISTORY_GRANT] ... a granted answer: our arrival span lifted`; no `REFUSED`.
4. **A date.** A second grant from "7 derniers jours" (or a date after some of the five) delivers only what lies after it - nothing older appears.
5. **A Remove still holds.** W1 removes `peer`, sends two messages, re-adds `peer`, grants "everything": the two messages sent while `peer` was out never reach W2.
6. **The phone.** The same grant with the phone as the newcomer's second device: it receives the history too, its own ask answered.

**2026-11-28, `1.8.3-alpha.2`, web (dev floor `1.8.3-alpha.1`):** steps 1 to 3 PASS (the default holds, the button shows for the adder only, the grant arrives with its notice). Owed: step 4 (a date), step 5 (a Remove still holds) and step 6 (the phone as the newcomer).

**Procedure for the lead (2026-12-11: what is left after the web pass).**

1. A dev group holding messages from before a chosen day: W1 grants "Depuis une date" with that day to a newly added member. PASS: only the messages from that day on arrive (the dialog is day-granular, so fresh messages cannot discriminate).
2. Mi 9T signed in as the peer second device receives the granted history. PASS: logs carry `[HISTORY_GRANT] ... asking`, `answering from`, `a granted answer: our arrival span lifted`, never `REFUSED`.
