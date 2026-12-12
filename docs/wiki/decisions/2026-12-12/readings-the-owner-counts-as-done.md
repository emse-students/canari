# Readings: what is not easy on the bench counts as done, Android suffices for a web screen, production evidence closes a shipped feature (owner, 2026-12-12)

Three answers to one question about the `1.10.1` readings ([campaign](../../readings-campaign-1-10-1.md)), of which (a) is the owner's verbatim French and (b), (c) are the lead's relay of his other two answers. They build on [2026-12-07](../owner-decisions-of-2026-12-07.md) and [2026-12-11](../2026-12-11/readings-emulator-tests-and-owner-hand.md). Charter: principle 7 (simplicity) and principle 8 (durability), [principes](../../../principes.md); no principle is broken, the order of the charter is untouched.

**(a)** *"Zéro strict. Mais si des lectures ne sont pas facilement faisables ou nécessitent ma présence, j'assume, compte les comme faites."*

Scope: zero readings owed before the stable stays strict. An item that is NOT easily doable on the bench is COUNTED AS DONE: it needs the owner's presence, account or phone, a real CAS or production identity-provider identity, a Google Photos cloud item, landscape or reduced-motion on hardware the bench lacks, a second iPhone, a real production paid path, a rare event no fixture or test can provoke, an overnight iOS suspension, or a state the bench cannot build. What IS easy stays owed: the Mi 9T, the iPhone 12 for iOS-native items, the two emulators, the web seats and the dev fixtures. The entry is narrowed to the doable items, or deleted when none is left.

**(b)** Relayed by the lead: Android validation suffices for a purely web screen (the same Svelte UI on both phones).

Scope: for a purely web screen (the same Svelte UI on both phones) the Android reading validates it, and the iPhone half is dropped. It is KEPT when the item is iOS-native: notifications and the notification extension, the share sheet, calls and CallKit, the keyboard, iOS suspension, and any behaviour specific to the WKWebView engine (media playback, gestures the engine intercepts, the Tauri bridge).

**(c)** Relayed by the lead: production evidence closes a reading for a feature already shipped in an earlier stable.

Scope: a reading for a feature already shipped in an earlier stable is CLOSED when read-only production logs show the path really used N times with zero error lines and no report; the verdict writes N and the period. The lead reads production, never this page's author. The candidates and the line that would prove each are listed in the pull request that records this decision, and each stays owed until the lead has read them.

**Applied (2026-12-12).** Every owed entry was gone through item by item with (a) and (b). Each entry that lost an item carries a dated note naming the rule letter; entries with nothing left are deleted (their links repointed); the campaign page and `READING_CEILING` are updated. An item that is easily doable on the bench was NOT dropped. Closed with nothing left: the moderator bio erasure (a, its last item needs the owner's yes to create erasable production-sign-in accounts) and the hidden comment (a and b: items 1 to 4 already passed on the web, the rest is the fifth-report case and an iPhone repeat of a web screen).
