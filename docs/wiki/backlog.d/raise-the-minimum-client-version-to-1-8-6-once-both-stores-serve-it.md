## P2 - Raise `minClientVersion` to 1.8.6 once both stores serve it (owner, 2026-12-03)

target: 1.9.2

_2026-12-05: moved to 1.9.2 when 1.9.0 was cut to a weekly size (owner, 2026-12-05)._

Owner's decision of 2026-12-03 ([decisions](../decisions/owner-decisions-of-2026-12-03.md)): when BOTH
Google Play and the App Store publish `1.8.6`, the floor rises from `1.8.3` to `1.8.6` on both
estates, forcing `1.8.4` and `1.8.5` to update.

- Read both stores (`bun tools/play-vitals/vitals.mjs`, the App Store state), never infer them.
- Raise it, then read `GET /api/version` on production AND dev before writing the new floor into
  [legacy-compatibility](../legacy-compatibility.md#the-floor-rule-raised-when-both-stores-serve-the-latest-update-owner-2026-10-24).
- Every entry whose removal condition is the floor alone at `1.8.4` (the push-unregister route) can
  then be removed: the floor passes `1.8.4`.
- Delete this entry the day the read shows `1.8.6`.
