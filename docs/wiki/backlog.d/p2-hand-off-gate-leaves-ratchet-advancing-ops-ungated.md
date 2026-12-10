## P2 - during an MLS hand-off to background engines, ratchet-advancing ops still run: DM creation, the drain, applied/flush checkpoints

target: 1.10.2

_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: found while fixing the duplicate 1:1 ([chat-delivery](../services/chat-delivery.md#one-live-11-per-creator-and-peer-2026-12-09)). Owner decision: the architectural gate ships in 1.10.1 after a deep review; 1.10.0 carries only the five-line `createGroup` park._

`holdForHandOff` (`BaseMlsService.ts`, 2711-2815) takes the MLS mutex and the catch-up gate, so ops parked behind them wait for `releaseHandOff`. Ops that reach the native layer WITHOUT those gates advance the ratchet after the state was exported, and the return reload then reports `live-ahead` or `epoch-regression` (`TauriMlsService.ts:1272-1285`, the E-level "UNGATED path advanced the ratchet after its export").

Entry points that skip the hold today:

- **DM creation**: `BaseMlsService.createGroup` -> `TauriMlsService.createGroupImpl` (`TauriMlsService.ts:1147-1151`), a native `creer_groupe`. Parked in 1.10.0 by `while (this.handOff) await this.handOff.takenBack`.
- **The drain**: checkpoints persisted with "Asked by: drain" during a hand-off (one seen 2026-12-07).
- **Applied/flush checkpoints**: `persistCheckpoint` (`BaseMlsService.ts:6441`) and `writeCheckpoint`/`persistState` (`TauriMlsService.ts:1160-1166`) (one seen 2026-12-08, "applied x3, flush x1"). Two of 194 scanned checkpoints were persisted during a hand-off.
- **Other native invokes** that mutate the ratchet or key store, for example `generer_key_packages_et_persister` (`TauriMlsService.ts:1673`); enumerate every `invoke` in the file, not only these.

Proposed fix: ONE choke point in the Tauri port through which every ratchet-advancing `invoke` passes and awaits `handOff.takenBack`, so a new op cannot forget the gate; plus a native counter in `recharger_mls_au_resume` (`src-tauri/src/commands/storage.rs:151`) that names the op which advanced the ratchet while handed off, so the next leak is accused by name instead of found by a regression. No key handling changes. Needs a deep review (MLS).

Related: [p2-rows-before-ratchet-tauri-resume-live-ahead-persist](p2-rows-before-ratchet-tauri-resume-live-ahead-persist.md), [hand-off-hold-failure-stops-the-ratchet](hand-off-hold-failure-stops-the-ratchet.md).
