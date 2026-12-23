## P2 - A fresh device after a revocation wipe still reconciles for frames it was never entitled to (HEAL-REVOKE-5, 2026-12-23)

target: 1.12.4

Read on dev `1.12.3-alpha.2` (build `dev.f5e577a`) with `bun archive/healrevoke.mjs --row 5`, W1 acting, W3 the victim: [campaign page, section 7](../cross-client-campaign-1-4-1.md#heal-revoke-5-2026-12-23-fail-and-the-failure-is-not-only-the-instruments). The entitlement floor of [history-reconciliation](../protocols/history-reconciliation.md#the-entitlement-floor---a-span-the-device-was-not-entitled-to-is-never-a-loss-2026-12-07) says a device whose entitlement starts reconciles for none of its pre-admission frames. On dev it does:

- the returned device and the fresh reference device, 48 groups each, logged `[HISTORY_RECONCILE] ... still holds frames it cannot read while ... answers nothing - electing somebody else` 238 times, and `holds nothing X lacks while this device holds frames it cannot read` 69 times, over 28 distinct groups;
- not one `predate this device's entitlement` line (the excusal) in the captured trails;
- neither device ever reported settled (`settledInMs: null`, 600 s stalls) although every row was `ready` and `syncing: 0`, so `theVictimHeldTheWorldFirst` and `bothSettled` stayed unmet and the row FAILED; the outcome that matters held (`equalityGap: []`, both devices saw the message sent while away).

**First step.** Find which unreadable kind raises it: the row keeps no console, so rerun it with the victim's console kept (`keepConsoles`) and classify each `[HISTORY_RECONCILE] ... cannot read` by frame kind. A `past-epoch-application` frame outside the device's own `withheld` windows is a genuine reconcile; any other kind (`secret-reuse`, `same-epoch-refusal`) is not the floor's subject and is a different defect. Also decide whether the settle predicate (`servable.mjs`) should treat "reconciling forever for frames nobody can give" as settled, or whether that wait is the defect's visible end.

**Done when** HEAL-REVOKE-5 passes on dev, then delete this entry and the matching line of `mls-key-package-pool-and-device-admission.md`.
