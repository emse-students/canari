## New-device notices: a local notification for a phone whose WebView is alive in the background

target: 1.10.2

Owner, 2026-11-19 ([decisions](../decisions/owner-decisions-of-2026-11-19.md)): yes, a phone whose WebView
is alive in the background also raises a LOCAL notification for a new device, disabled in one gesture,
with its own notification category and Paraglide strings. Not built: it is not a small change (checked
2026-12-13). It needs a dedicated Android channel declared in `CanariApplication.ensureChannels` with
localized `notif_new_device_*` resources, the iOS counterpart, tap routing, the one-gesture switch, and
Kotlin tests; today the native engine posts the notice on the shared messages channel.

The two other answers are DONE and need nothing: a device first seen in a tree this device just joined is
not announced (`isNewToItsOwner`, pinned by the "fresh install joins a group" and "old web device re-added
on a young device" cases of `deviceNotices.svelte.test.ts`), and 7 days stays the bound of a contact's
line. The notices ship in every stable since `1.5.0`
([mls-protocol](../protocols/mls-protocol.md#new-device-notices-decided-by-the-user-2026-10-22-refined-the-same-day));
their phone readings are a row of [the readings owed](../plan.md#readings-owed).
