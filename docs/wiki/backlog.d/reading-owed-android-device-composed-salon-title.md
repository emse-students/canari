## P2 - Reading owed - iPhone: a salon notification shows the channel name built on the phone (Android passed)

target: 1.12.6

_2027-01-01 (owner): the bench iPhone is plugged back in on 2027-01-02; this reading is taken that day on the current 1.12.6 pre-release ([decision](../decisions/2027-01-01/the-owner-answers-of-2027-01-01.md))._

reading-bucket: E
reading-when: next-alpha
reading-procedure: On the bench iPhone (build carrying slice E2c PR 4), against dev with the `PUSH_DEVICE_COMPOSED_TITLES` switch on and the app signed in with a community and a salon synced: a salon push from another account shows a banner (notification extension, app closed) and then, app in the foreground, a notification naming the community and the salon, though the payload carried neither. Then send a push for a salon created after the last sync (the device holds no name for it): the banner reads the generic unnamed-salon word, never a wrong name, with one `[CHANNEL_NAMES] ... no name is held` notice in the device log (`python -m pymobiledevice3 syslog live`). PASS on both deletes this entry.

**The Android half PASSED on 2026-12-29** on the Mi 9T, `1.12.5-alpha.2`, dev, switch on: a wake push showed "<community> - #général : <sender>", named by `[CHANNEL_NAMES]` from the names the device holds; a salon created after the last sync showed "#Salon : <sender>" with one WARN `[CHANNEL_NAMES] ... the push named nothing and no name is held (channel-name-not-held)`. **Signing out and in does NOT remove the copy**: names are synced for every salon, opened or not, so the no-name branch is read with a salon created after the last sync, as above.

Slice E2c ([page](../protocols/sealed-names-slice-e2-cd.md#e2c-pr-4-of-4---the-ios-reader-built-2026-12-26)): the iOS reader was verified by compiling and by source guards only.
