## P1 - admission fix-forward: re-arm the refusal at the commit gate

target: 1.12.4

_2026-12-25: retargeted from `1.12.3` (shipped 2026-12-25): the reading is due on or after 2026-12-29._

### P1 - the admission fix-forward, slice 5 only: re-arm the refusal at the commit gate behind its gate (slice 4, the disarmed reading, is built and read)

Slices 1 to 5 are BUILT. Slice 5 (the refusal at the commit gate, `403 EXTERNAL_ENTRY_NOT_ADMITTED`, behind `platform_config.admission_gate_mode`, default `count`) and its three prerequisites (provenance `writtenBy`, the reading under the row's lock in the advance's transaction, the witness line) are in [the design page](../protocols/admission-fix-forward-slice-5.md). The earlier readings were CONCLUDED early by the owner on 2026-12-15 ([decisions](../decisions/2026-12-15/timed-production-readings-may-conclude-early.md)).

**Readings taken 2026-12-22** (production read-only, the page lists the queries): bases written by a commit `writtenBy` commit=14, refresh=556; 0 `gate-%` rows since `1.12.1` shipped (2026-12-21 17:22Z). Dev was switched to `refuse`; the rig's ADM-11 and ADM-12 both PASS, marked PASS-DIRTY only because of startup debug lines (W6) the rig classifier does not list, and no `[ADMISSION_GATE]` line appeared (the gate was not exercised by them). **Production was switched from `count` to `refuse` at 2026-12-22 13:45:25Z.**

**What is left is one reading, the lead's (production, read-only), on or after 2026-12-29:** read the `[ADMISSION_GATE] REFUSED` lines of the production chat-delivery log. Any honest refusal sets `admission_gate_mode` back to `count`; none, and this entry is deleted. (It is not titled `Reading owed - `, so [gate 9](../cicd.md#gate-9-a-stable-is-refused-while-a-reading-is-owed-2026-12-11) does not hold a stable for it; the date is after `1.12.2`, hence the target.) *Size: a log read.*
