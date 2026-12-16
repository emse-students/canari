## P2 - iOS native: share sheet and suggestions, system theme, glass pill, factory wipe and traces

target: 1.11.1

_Consolidated by chantier (owner decision, 14 December 2026): each section below is a former entry of this area, its substance unchanged. Readings that carry the `Reading owed - ` title stay separate entries._

### P2 - the iOS share sheet still offers the previous account's sender as a person after a sign-out (2026-11-24)

Read FAILED three times on the iPhone 12 (2026-11-24, 2026-11-26, 2026-12-11): after a sign-out the
share sheet's person row still offers the previous account's senders, although the app's
`INInteraction.delete` and `deleteAll` and the extension's own group erase (the donation ledger, [mobile](../frontend/mobile.md#communication-notifications-owner-2026-11-21)) all answered success.
Deleting is therefore not the lever: the system keeps the suggestion.

**Built (fix/native-residuals, compiled by CI only): the sender is never offered.** The extension's
`messageIntent` now builds the sender `INPerson` with `suggestionType: .none` (it already did for a
group's stand-in), so a donated message no longer makes its sender a share-sheet contact; the
notification style reads only the name and the face. The app's own conversation suggestions
(`ShareSuggestions`) stay and are erased at sign-out. Pinned from source
(`iosCommunicationNotifications.test.ts`); the phone is the only judge.

**Closes when** a sender who DM'd the signed-out account is not offered in the person row after the
sign-out (the procedure is in the pull request body). If a person still shows with a donation made
by this build, the system cache outlives the opt-out and the entry needs another answer.
### P3 - the iOS share suggestions carry no photo (2026-11-20)


_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.10.0; 1.10.0 holds in-flight work only)._

_2026-12-05: moved to 1.10.0 when 1.9.0 was cut to a weekly size (owner, 2026-12-05)._

The Android shortcuts now carry each conversation's picture ([sharing](../frontend/sharing.md)). The
iOS donation (`ShareSuggestions.swift`, one `INSendMessageIntent` per conversation with a
`speakableGroupName`) carries no `INImage`, so Siri's and the share sheet's suggestions show a
generic glyph where Messenger shows a face. Not trivial: an image per donation
(`INInteraction` / `setImage(_:forParameterNamed:)`) from a cached file the plugin can read, the
same two sources (peer photo, group or community media) and the same initials disc as
`canari_push.mm`'s `CanariInitialsImagePath`. Measure on the iPhone 12 first that the sheet shows
the image for a group-name intent at all.

**2026-11-23, `1.8.0-alpha.3` ([iPhone 12 sitting](../device-verification.md#the-readings-of-2026-11-23-180-alpha3-iphone-12-the-resume-from-settings-the-pushes-name-and-logo-the-banners-the-share-logos-the-ios-27-launch)): the measure is taken.** In the share sheet of Photos the Canari suggestions (a DM, a group, a salon channel, a community channel) are EMPTY grey circles with the Canari badge: no photo for the person who has one, no glyph, as the entry says. The donation is published at every launch (`[ShareSuggestions] publish: 5 of 5 donated`), so what is missing is the `INImage`, nothing else.

### P3 - iOS: the system theme does not follow a live switch of the phone's theme (2026-10-19)


_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.10.0; 1.10.0 holds in-flight work only)._

_2026-12-05: moved to 1.10.0 when 1.9.0 was cut to a weekly size (owner, 2026-12-05)._

**Re-read 2026-11-11: unchanged** (no trait observer in the iOS sources).
The window override pins `prefers-color-scheme` to the page's own command, so in the `system` preference the iOS app reads the phone at start only (true since 2026-09-30; made explicit by the camera fix). Following it live needs native to post the screen's trait style to the page. [android-ios-parity](../frontend/android-ios-parity.md#the-system-theme-on-ios-is-read-at-start-only)

### P3 - an iOS trace item from the `1.7.3-alpha.7` iPhone reading: three "Raised" lines for two sends


_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.10.0; 1.10.0 holds in-flight work only)._

_2026-12-05: moved to 1.10.0 when 1.9.0 was cut to a weekly size (owner, 2026-12-05)._

_2026-12-01: moved to 1.8.5 when 1.8.4 shipped._

_2026-11-28: moved to 1.8.4 when 1.8.3 shipped._

- Three "Raised" log lines for two sends: find which line is the duplicate and whether a banner was posted twice. Needs the iPhone log of that reading (not in the repo); the web/iOS path logs `[NOTIF] Raised for <conv>.` once per constructed notification, so a third line is a third notification (a reaction or mention) or a double raise. Take a fresh iPhone log of two sends before reading code.

_2026-12-13: the second item (the generic banner for a first-seen group while suspended) is closed as decided: [mobile](../frontend/mobile.md#background-mls-decrypt-ladder)._

### P3 - Two names still end with an ellipsis after the fade sweep: the iOS native header title


Seen on the `1.10.1-alpha.3` readings (2026-12-11, [device-verification](../device-verification.md)). The
owner's rule is that a name is never cut with an ellipsis (`.text-fade`, #4736).
One place still ends one (the revealed author line was the other, now closed):

- _The post's revealed author line is closed: it fades (`text-fade`) at the head of the 1.10.2 branch; its computed `text-overflow` is `clip`._
- **The iOS native glass header title.** On the iPhone 12 (`101000103`) the conversation header pill
  reads `Bench-names-...` for the group `Bench-names-D2`: the title is drawn by the native piece, whose
  comment in `nativeGlassPiece.svelte.ts` says it is "truncated like the web's `truncate`". The web
  header title on the Mi 9T already fades (`text-fade`, computed `text-overflow: clip`), so the two
  platforms disagree on the same screen.

The reading that closes it: a long group name in the header on the iPhone fades or is shown whole. The native side needs a
fade (a gradient mask on the label) or a different rule agreed with the owner, since a native label
cannot take the CSS class.
