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
  the device list, plus the devices this device's own group trees name (the list omits a device idle
  for 30 days; the single-device lookup has no cutoff), and seeds the record with every published key,
  dated or not. The keys of devices this device's own trees name are read from those trees, so the
  server is out of the baseline for them; pending shrinks to devices listed but in no tree. A listed device the server fails to answer is marked PENDING: it never blocks the
  baseline, its key follows the old age rule until its first answer, and each registration retries it.
  Still unanswered after `BASELINE_PENDING_ACCUSE_AFTER` (5) registrations, it is accused once at
  warn (`Log.w`, the level the in-app log records; `Log` has no error level). After the baseline, the
  server's list never re-seeds the record. The write is dropped if the account changed mid-pass. This is a trust on first use, the
  same bargain the pins make: a device the server inserted BEFORE the baseline is not caught.
- **The rule.** In `deliverDeviceEvents`, an `owner-alert` event whose key is `unknown` to a
  baselined record alerts BEFORE and WITHOUT any age lookup, so a server that lies about the age or
  answers errors can neither silence the alert nor park it as undecided (only the own-conversations
  line needs the age; it is skipped when the age is unanswered). The override is logged at warn. `known`
  keys follow the old age rule; `unbaselined` (an upgrade, an unanswered device, a corrupt record)
  leaves the old rule untouched, so nothing new fires for devices the account always had.
- **Growth.** A key alerted on is added to the record, so the owner is told once and a repeat is quiet.
  Tapping "Not me" still revokes as before ([owner alert](mls-protocol.md#device-binding)).
- **Expert place.** The device management panel (`DeviceManagementPanel.svelte`) has a collapsed
  "Empreintes gardees sur cet appareil (pour les connaisseurs)" disclosure listing THIS device's own
  fingerprint (its pin, read locally) and the kept fingerprints by device name. Never pushed, never a banner.

## Choices taken (all reversible)

1. Record kept in local storage next to the notices, not in the sealed MLS state (keeps MLS state out
   of scope; the cost is that a cleared browser re-baselines).
2. Baseline from the server list once, rather than asking the owner to confirm it (the owner wants no
   friction).
3. Alert only on the owner alert path, not on the contact line, whose 7-day window is unchanged.
4. The expert view lists what this device KEPT, not a side-by-side with the server's list.
5. The baseline does not widen to devices idle beyond the server list's 30 days (taken by the lead during the owner's absence, 2026-12-31): a `pinned` alert for such a device is the intended signal, and the rule changes only after one confirmed false `pinned` case.

## Known limits

- A device the server inserted BEFORE the baseline stays trusted (trust on first use).
- A reset of local storage (cleared browser data) forgets the record and the next baseline takes the
  server's list again: trust goes back to the server for that moment.
- A server withholding the commit that adds the device (a fork) raises no event, so nothing alerts:
  this record only judges commits this device merged.
- A pending device's key follows the age rule until it answers. A server can therefore keep one
  legitimate listed device pending (a device listed but in none of this device's trees) and present a
  new key for it with a false old age: silent apart from the one `Log.w` after five registrations.
  Accepted: it is no worse than the first-sight trust of the baseline itself.
Pinned by `ownDeviceFingerprints.test.ts`, the "lying device list" and "answers errors" cases of
`deviceNotices.svelte.test.ts` and the baseline cases of `deviceNoticeWiring.test.ts`.
