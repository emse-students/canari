## P1 - admission fix-forward: re-arm the refusal at the commit gate

target: 1.12.1

### P1 - the admission fix-forward, slice 5 only: re-arm the refusal at the commit gate behind its gate (slice 4, the disarmed reading, is built and read)

Slices 1 to 5 are BUILT. Slice 5 (the refusal at the commit gate, `403 EXTERNAL_ENTRY_NOT_ADMITTED`, behind `platform_config.admission_gate_mode`, default `count`) and its three prerequisites (provenance `writtenBy`, the reading under the row's lock in the advance's transaction, the witness line) are in [the design page](../protocols/admission-fix-forward.md#slice-5---the-re-arm-built-behind-its-switch-2026-12-20). The earlier readings were CONCLUDED early by the owner on 2026-12-15 ([decisions](../decisions/2026-12-15/timed-production-readings-may-conclude-early.md)).

**What is left is the arming, the lead's, in order** (the page lists the queries): the share of bases written by a commit once the stable carrying this has run; the `gate-%` count still at zero; then the switch to `refuse` on dev, the rig's ADM-11/12, then production with the delivery log's `[ADMISSION_GATE] REFUSED` read a week later. Delete this entry the day production runs at `refuse` with no honest refusal. *Size: a reading and one UPDATE.*
