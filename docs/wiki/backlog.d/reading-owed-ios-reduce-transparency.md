## P3 - Reading owed - iPhone: Reduce Transparency removes the tinted backgrounds

target: 1.12.6

_2027-01-01 (owner): the bench iPhone is plugged back in on 2027-01-02; this reading is taken that day on the current 1.12.6 pre-release ([decision](../decisions/2027-01-01/the-owner-answers-of-2027-01-01.md))._
reading-bucket: E
reading-when: next-alpha
reading-procedure: On the bench iPhone, an installed pre-release carrying it: (1) with Settings > Accessibility > Display & Text Size > Reduce Transparency OFF, open the Feed: the tinted backdrop and translucent cards are drawn; (2) switch it ON, return to the app WITHOUT killing it: backdrop gone, cards opaque; (3) kill and relaunch with it ON: no backdrop from the first frame; (4) switch it OFF, return: the backdrop is back. PASS = all four. On a fail read the `[CanariIOS] Reduce Transparency published` lines (`pymobiledevice3 syslog live`).

Built: the iOS shell pushes UIKit's flag to the page and `backdropStore.svelte.ts` drops the layer and the translucent cards
([section-backdrops](../frontend/section-backdrops.md#reduce-transparency-on-ios)). The store is unit-tested; the native half is
verified by compiling only, so the iPhone is the proof. If the bench iPhone is still absent when the stable comes, it is deferred
with a `deferred:` line, as the rules allow.
