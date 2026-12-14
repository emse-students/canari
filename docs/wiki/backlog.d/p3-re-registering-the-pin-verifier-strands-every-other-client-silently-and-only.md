## P3 - re-registering the PIN verifier: two readings are left (2026-09-04)

target: 1.10.3

Built on main (2026-12-13): the pushed `pin_reset_elsewhere` frame, the durable salt-fingerprint check on reconnect and on return
(`pinResetElsewhereSuspectedImpl`), the re-seal while the old key is in memory, and the gate's `local_state_sealed_before_reset`
([decision](../frontend/modules/auth.md#a-pin-reset-elsewhere-is-re-sealed-never-lost-owner-decision-2026-12-02)).

**Owner decision, 2026-12-13:** a device LOCKED during a "forgot PIN" reset is NOT rescued: a reset deliberately cuts the old PIN
everywhere, and it starts fresh from the backup or the other devices. Rejected: keeping the old salt, and a second at-rest copy of the
device key under the recovery code. A PIN CHANGE (same salt) keeps its old-PIN recovery. A re-seal killed half way is
[its own entry](p2-a-re-seal-killed-half-way-leaves-stores-under-a-key-nothing-derives.md).

What remains, nothing buildable:

- (a) a vault login (web) writes no sealing-salt record; this closes as users PIN-unlock (wiki note);
- (b) the production count of members in that state, a read-only table query for the lead.

_Context, from the former backlog section "The harness itself":_ Open findings about the instrument; the reasoning is on
[cross-client-harness-findings](../cross-client-harness-findings.md). **DECIDED 2026-10-18: the whole test tooling is reformed NOW, not after a wholesale rig change** (user: "on est a un nombre de test aberrant") - [WP-TEST-TOOLING-REFORM](../decisions/decided-by-the-user-on-2026-10-18-every-design-question-answered.md); the "waits for a wholesale rig change" lines below are that reform's scope.
