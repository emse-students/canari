## P3 - The partnership poster save detects a layout an old server silently stripped

target: 1.10.2

_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

From the review of #4674. An old server answers `200` without `layoutText`, so the poster is saved with its layout dropped and nothing says so. The save must check that the response echoes the layout and raise a save error when it does not; the `catch` of `PartnershipEditor.svelte` (~180) must `Log.w` the write error (it swallows it today). Test: a `200` without the layout is an error, and the catch logs.
