## P2 - PC reading, before the PC opening ships: Windows Hello + Chrome and Touch ID + Safari offer PRF (and whether the passkey is synced)

target: 1.12.4

The key store of slice 2 ([slices](../protocols/vss-referent-pc-slices.md#slice-2-built-2026-12-24-the-pc-key-store)) is
unreachable code with a typed no-PRF refusal and no fallback, so it merged without this reading (lead, 2026-12-24,
reversible). **It gates slice 4, the opening of `/vss/referents` on the web**
([the opening](p2-vss-referents-on-a-pc-opening.md)): on the lead's bench, Windows Hello with Chrome, and Touch ID with
Safari, each create a passkey with the PRF extension and return an output at an assertion; note for each whether the
creation's backup flags say the passkey is synced. Delete this entry once both are read and written into the slices page.
