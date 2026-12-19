## P1 - admission fix-forward: re-arm the refusal at the commit gate

target: 1.12.0

### P1 - the admission fix-forward, slice 5 only: re-arm the refusal at the commit gate behind its gate (slice 4, the disarmed reading, is built and read)

Slices 1 to 4 are built and read; the gate's readings (slice 3's 14 days, the members' count by `kind`, slice 4's `gate-%` reading) were CONCLUDED early by the owner on 2026-12-15 (all zero at 9 of 14 days, [decisions](../decisions/2026-12-15/timed-production-readings-may-conclude-early.md)), so the re-arm is unblocked. Design and the gate: [admission-fix-forward](../protocols/admission-fix-forward.md#slice-4---the-refusal-belongs-to-the-ordering-point-designed-2026-12-01).

Still DISARMED: `readServerAdmission` / `countServerAdmission` (`apps/chat-delivery-service/src/services/messaging.service.ts`) read the committer's standing on every external commit into a group conversation and count `gate-no-leaf` / `gate-unread` in `uninvited_entries`, refusing nothing.

**To build:** the same predicate refusing instead of counting, with a typed code an honest client reads as "ask a member" (slice 3's path), after its three [prerequisites](../protocols/admission-fix-forward.md#slice-5s-prerequisites): the gate reads only a base the accepted commit itself wrote, read inside the commit's transaction with its row locked, and the members' witness either reaches the user or removes the entrant.

**How to check:** a test that an external commit by a user holding no leaf is refused with the typed code and leaves nothing (no epoch advance, no freeze); one holding a leaf, a 1:1 and a key group still pass; then the re-arm behind its own production reading (zero `gate-%` rows served as refusals to honest clients). *Size: about one week.*
