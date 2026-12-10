## P2 - a reload in the instant after a first PIN interrupts the enrolment, and the next load rotates the device identity

target: 1.10.2

_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.9.2; 1.10.0 holds in-flight work only)._

_2026-12-05: moved to 1.9.2 when 1.9.0 was cut to a weekly size (owner, 2026-12-05)._

Found by the admission rig on 2026-11-26 ([admission-fix-forward](../protocols/admission-fix-forward.md)).
A navigation right after the first PIN reloads the page while the device's enrolment is in flight: the
next document finds a device id with no saved MLS state and rotates it (`[MLS] Rotating device identity
(saved state lost ...)`), and the abandoned id is retired server-side. The rig now waits for the new
device's KeyPackage before leaving the page, which hides the defect from the rig but not from a person
who reloads.

**What closes it:** the enrolment is resumable from durable state - the device id is written only with
the state it names, or an enrolment found half-done is completed rather than read as "saved state
lost" - with a test that reloads between the two writes and asserts the same device id afterwards and
no rotation line.
