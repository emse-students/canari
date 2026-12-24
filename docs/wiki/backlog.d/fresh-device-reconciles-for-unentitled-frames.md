## P2 - A fresh device after a revocation wipe still reconciles for frames it was never entitled to (HEAL-REVOKE-5, 2026-12-23)

target: 1.12.4

Read on dev `1.12.3-alpha.2` (build `dev.f5e577a`) with `bun archive/healrevoke.mjs --row 5`, W1 acting, W3 the victim: [campaign page, section 7](../cross-client-campaign-1-4-1.md#heal-revoke-5-2026-12-23-fail-and-the-failure-is-not-only-the-instruments). The entitlement floor of [history-reconciliation](../protocols/history-reconciliation.md#the-entitlement-floor---a-span-the-device-was-not-entitled-to-is-never-a-loss-2026-12-07) says a device whose entitlement starts reconciles for none of its pre-admission frames. On dev it does:

- the returned device and the fresh reference device, 48 groups each, logged `[HISTORY_RECONCILE] ... still holds frames it cannot read while ... answers nothing - electing somebody else` 238 times, and `holds nothing X lacks while this device holds frames it cannot read` 69 times, over 28 distinct groups;
- not one `predate this device's entitlement` line (the excusal) in the captured trails;
- neither device ever reported settled (`settledInMs: null`, 600 s stalls) although every row was `ready` and `syncing: 0`, so `theVictimHeldTheWorldFirst` and `bothSettled` stayed unmet and the row FAILED; the outcome that matters held (`equalityGap: []`, both devices saw the message sent while away).

**BUILT 2026-12-24 (cause found in code; the reading is owed against the deployed server).** The floor above is the PERSON's windows, empty for a 1:1, a key group and a member's new device, so a wiped-and-returned device was served frames sealed before ITS admission. The history routes now drop them on the seat's recorded admission ([the device floor](../protocols/history-reconciliation.md#the-device-floor---a-frame-sealed-before-this-devices-admission-is-never-served-2026-12-24)). Server-only, so the row passes only on a dev that serves it.

**Owed:** re-run `bun archive/healrevoke.mjs --row 5` on dev once the server carrying this is deployed; if it still stalls, the first step below stands.

**First step (only if the re-run still fails).** Find which unreadable kind raises it: the row keeps no console, so rerun it with the victim's console kept (`keepConsoles`) and classify each `[HISTORY_RECONCILE] ... cannot read` by frame kind. A `past-epoch-application` frame outside the device's own `withheld` windows is a genuine reconcile; any other kind (`secret-reuse`, `same-epoch-refusal`) is not the floor's subject and is a different defect. Also decide whether the settle predicate (`servable.mjs`) should treat "reconciling forever for frames nobody can give" as settled, or whether that wait is the defect's visible end.

**Done when** HEAL-REVOKE-5 passes on dev, then delete this entry and the matching line of `mls-key-package-pool-and-device-admission.md`.
