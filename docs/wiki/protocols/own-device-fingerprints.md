# Own-device fingerprints kept locally (2026-12-24)

Owner decision of 2026-12-24 ([hardening decisions](../decisions/2026-12-24/hardening-decisions-of-2026-12-24.md),
item a): each device remembers the key fingerprints of its own account's devices and raises the
existing "Nouvel appareil sur ton compte" alert on a key it never kept, WITHOUT trusting the server's device
list, and with no new step, banner or number to compare. Charter principles 1 (your messages are
yours) and 7 (simplicity). MLS key handling and openmls state are untouched.

## The gap it closes

The in-app owner alert is raised from a signed commit, then SUPPRESSED when the server states the key
is old (`isNewToItsOwner`, [device events](mls-protocol.md#device-binding)). A server that lies about
a key's age, or lists it with no date, silenced the alert. Now the server's age may only suppress a
key THIS DEVICE already kept.

## Mechanism

- `frontend/src/lib/utils/chat/ownDeviceFingerprints.ts`: a per-account record in local storage
  (`ACCOUNT_KEY.ownDeviceFingerprints`, wiped with the account) of `userId:deviceId|fingerprint`
  strings (the `deviceEventKey` shape, first 8 bytes of SHA-256 over the signature key) plus a
  `baselined` flag. Public identifiers, no secret, bounded at 128.
- **Baseline, once.** At registration `baselineOwnDeviceFingerprints` (`deviceNoticeWiring.ts`) reads
  the device list and each device's published keys and seeds the record, only when EVERY listed device
  answered. After it, the server's list never re-seeds the record. This is a trust on first use, the
  same bargain the pins make: a device the server inserted BEFORE the baseline is not caught.
- **The rule.** In `deliverDeviceEvents`, an `owner-alert` event whose key is `unknown` to a
  baselined record alerts whatever age the server states; the override is logged at warn. `known`
  keys follow the old age rule; `unbaselined` (an upgrade, an unanswered device, a corrupt record)
  leaves the old rule untouched, so nothing new fires for devices the account always had.
- **Growth.** A key alerted on is added to the record, so the owner is told once and a repeat is quiet.
  Tapping "Not me" still revokes as before ([owner alert](mls-protocol.md#device-binding)).
- **Expert place.** The device management panel (`DeviceManagementPanel.svelte`) has a collapsed
  "Empreintes gardees sur cet appareil (pour les connaisseurs)" disclosure listing the kept
  fingerprints by device name. Never pushed, never a banner.

## Choices taken (all reversible)

1. Record kept in local storage next to the notices, not in the sealed MLS state (keeps MLS state out
   of scope; the cost is that a cleared browser re-baselines).
2. Baseline from the server list once, rather than asking the owner to confirm it (the owner wants no
   friction).
3. Alert only on the owner alert path, not on the contact line, whose 7-day window is unchanged.
4. The expert view lists what this device KEPT, not a side-by-side with the server's list.

## Known limits

A device idle for over 30 days is absent from the device list: if it was missing at the baseline and
comes back, it alerts once (a rare, honest false positive). A server that inserted a device before the
baseline stays trusted. Pinned by `ownDeviceFingerprints.test.ts` and the "lying device list" case of
`deviceNotices.svelte.test.ts`.
