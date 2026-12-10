## P2 - a re-admitted device calls its own exclusion window a loss, and reconciles for it (2026-08-26, widened 2026-08-30)

target: 1.10.2

_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.9.1; 1.10.0 holds in-flight work only)._

_2026-12-08: retargeted from `1.9.0` (shipped 2026-12-08)._

_2026-12-05: moved to 1.9.0 when 1.8.6 and 1.8.7 shipped._

**BUILT 2026-12-07 (draft PR, under an adversarial review), owed its two rig readings.** The design is
[the entitlement floor](../protocols/history-reconciliation.md#the-entitlement-floor---a-span-the-device-was-not-entitled-to-is-never-a-loss-2026-12-07):
a `past-epoch-application` frame is no loss only if the server queued it INSIDE one of the
device's own `withheld` windows (a single admission-instant floor was refused in review: it would
hide a genuine loss from before a removal); and those windows are left out of both state keys and
stated on the `history_state` frame, so a withheld message stops making the keys differ on every
connection. No migration, no clock. **READINGS OWED, on the rig: GRP-8 AND HEAL-REVOKE-5** (no
reconciliation raised for the exclusion window, no re-ask on the next connection; a fresh device
after a revocation wipe reconciles for none of its pre-admission frames). Never read "no fingerprint
repeats across runs" as "new messages". Delete this entry when both readings pass.

(The original brief, kept until then: an ENTITLEMENT FLOOR per group at every entitlement START,
re-admission AND a fresh device after a revocation wipe.) **The policy question
is DECIDED (user, 2026-10-14): a Remove holds**, and answering peers now withhold every member's
window - so a withheld message is re-asked on every connection until this floor exists; the server
side of it, membership intervals, is migration `030`
([history-reconciliation](../protocols/history-reconciliation.md#a-remove-holds-against-a-later-re-add---the-answering-peer-withholds-the-window-decided-by-the-user-2026-10-14)).
A sent message is now dated by the server's receive time; only copies written before that change are
undated, and those are placed by their client clock with a one-hour margin
([measurements and the discriminator](../protocols/campaign-measured-defects.md#a-re-admitted-device-calls-its-own-exclusion-window-a-loss-2026-08-26),
[open-questions](../open-questions.md#is-a-remove-meant-to-be-durable-against-a-later-re-add)).
**`minClientVersion`:** the withholding runs on the ANSWERING device, so an answerer
on an older build still sends the window unfiltered; the guarantee is complete only once
`minClientVersion` reached `1.2.9` on production on 2026-10-29 (#1878), by [the floor rule](../legacy-compatibility.md#the-floor-rule-raised-when-both-stores-serve-the-latest-update-owner-2026-10-24). **And a known abuse, accepted with the decision:** a member can remove and re-add someone
to open an artificial window, making that span unrestorable to every new device while the person
stays; nothing tells it from a real removal.

_Context, from the former backlog section "MLS state, device healing and delivery - the defects the campaign measured":_ Open entries only; each carries a title, what is left and a link. The measurements, recurrences and
refuted readings are on [campaign-measured-defects](../protocols/campaign-measured-defects.md), the
cold-start ledger on [history-reconciliation](../protocols/history-reconciliation.md).
