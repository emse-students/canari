## P2 - a leave whose checkpoint failed still releases the guard, over a live manager ahead of `mls.bin`

target: 1.10.2

_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.9.1; 1.10.0 holds in-flight work only)._

_2026-12-05: moved to 1.9.1 when 1.9.0 was cut to a weekly size (owner, 2026-12-05)._

**What is wrong.** `runLeave` (`screenLifecycle.ts`) releases the foreground guard in a `finally`,
also after a FAILED checkpoint: holding it would strand background delivery for good. But the live
manager then holds a ratchet advance `mls.bin` does not (`has_unsaved_ratchet_advance`), and every
background `mls.bin` writer now loads a file that is behind: the iOS quick reply routed native on the
released guard (#4304), the outbox retry, the Android `OutboxRetryWorker`. A frame they send
re-issues a generation the live manager already spent; the peers refuse the second as
`SecretReuseError`, and the return's reload only finds it (`LiveAhead`). Rare - it needs a failed
seal or write at the leave - but a race that heals is still a defect.

**What closes it, deterministically.** The background writer refuses while a live manager in this
process is ahead of the file, read from the manager itself, not from the guard's deadline: a
process-global view of `has_unsaved_ratchet_advance` the CAS write
(`background_write_mls_bin_compare_and_swap`) checks, typed as its own refusal like `WarmProcess`.
The iOS route then asks the same fact and hands such a reply to the page, which sends it at its
return. The lock order is the trap: the writer holds `mls_bin_write_lock`, which ranks after the
manager mutex, so the fact must be an atomic the manager's flag setters keep, never a lock taken
there. Tests: a Rust test driving an export, a failed write, then a background send refused; the
shape test of the route.

Related: [the port hold](hand-off-hold-failure-stops-the-ratchet.md), the
other way a leave hands over a ratchet still moving. Where it is described:
[mobile](../frontend/mobile.md#one-notification-delegate-and-a-tap-that-waits-for-the-page-2026-11-01).
