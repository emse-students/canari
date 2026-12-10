## P2 - re-registering the PIN verifier strands every other client SILENTLY, and only its next unlock finds out (2026-09-04)

target: 1.10.2

_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.9.1; 1.10.0 holds in-flight work only)._

_2026-12-05: moved to 1.9.1 when 1.9.0 was cut to a weekly size (owner, 2026-12-05)._

Open: nothing tells an unlocked client its vault material was replaced; every HEAL-NEW row strands W1/W2.
The wipe repair is measured (`newdevice.mjs --device W1`). Owed: do the same digits give an acceptable
verifier, does "ancien PIN" restore or reset MLS state, has production ever had a member in this state
([detail](../cross-client-harness-findings.md#re-registering-the-pin-verifier-strands-every-other-client-silently-2026-09-04)).

**2026-12-02, the owed questions answered from the code** (no measurement taken; the production count
stays owed). (1) The same digits ARE accepted by the server after a reset - the stranding is the LOCAL
key: on a PIN-derived build (web, desktop) the device key is PBKDF2 of the PIN with the SERVER's salt
(`deriveDeviceKeyB64`), a reset mints a new salt, so the same digits derive another key. (2) The
"ancien PIN" recovery CANNOT restore a client stranded by a RESET: it derives the old key from the
CURRENT salt (`pinChange.ts`, "the same server salt"), and the old salt is gone with the deleted row
and is cached nowhere on purpose. It only serves a PIN CHANGED elsewhere (salt kept). So the gate's
message offers a path that cannot succeed after a reset, and the device's server footprint was purged
by that reset anyway. (3) On a phone whose at-rest key is hardware-held ([auth](../frontend/modules/auth.md#pin-and-device-key)) nothing local is stranded:
the key is not a function of the PIN. Then decided by the owner (below): what a live
client does when told its account was reset elsewhere - restart as a new device at once (its local
history is unopenable after the next lock), or re-seal its history under the new PIN while it still
holds the old key in memory (principle 2) - and how the gate tells "reset elsewhere" from "changed
elsewhere" (a fingerprint of the sealing salt kept beside the state would say it).

**2026-12-02, owner decision, built:** a live web/desktop client told its account was PIN-reset
elsewhere RE-SEALS its history under the new PIN while it still holds the old key (principle 2); a
sealing-salt fingerprint beside the state lets the gate tell "reset elsewhere" from "changed
elsewhere", and the "ancien PIN" path is no longer offered where it cannot work
([decision](../frontend/modules/auth.md#a-pin-reset-elsewhere-is-re-sealed-never-lost-owner-decision-2026-12-02)).
Still owed: a device locked or offline during the reset keeps an unopenable history (nothing to
re-seal with); the production count of members in that state; a re-seal KILLED half way
([its own entry](p2-a-re-seal-killed-half-way-leaves-stores-under-a-key-nothing-derives.md), 1.8.7).

_Context, from the former backlog section "The harness itself":_ Open findings about the instrument; the reasoning is on
[cross-client-harness-findings](../cross-client-harness-findings.md). **DECIDED 2026-10-18: the whole test tooling is reformed NOW, not after a wholesale rig change** (user: "on est a un nombre de test aberrant") - [WP-TEST-TOOLING-REFORM](../decisions/decided-by-the-user-on-2026-10-18-every-design-question-answered.md); the "waits for a wholesale rig change" lines below are that reform's scope.
