## P3 - Reading owed - iOS: Reduce Transparency drops the section backdrops

target: 1.12.6

Built: the iOS shell carries `UIAccessibilityIsReduceTransparencyEnabled` to the page (`window.__canariReduceTransparency`
and the `canari:reduce-transparency` event, `canari_ios.mm`), and `backdropStore.svelte.ts` drops the layer and the
translucent cards when it is on ([section-backdrops](../frontend/section-backdrops.md#reduce-transparency-on-ios)). The
store is unit-tested; the native half is verified by compiling only, so the iPhone is the proof.

**Procedure (the lead, iPhone 12, an installed pre-release carrying it):** (1) with Settings > Accessibility > Display
& Text Size > Reduce Transparency OFF, open the Feed: the tinted backdrop and the translucent cards are drawn;
(2) switch Reduce Transparency ON, return to the app WITHOUT killing it: the backdrop is gone and the cards are opaque
(the change is delivered at the activation or on the notification); (3) kill and relaunch with it ON: no backdrop from
the first frame of the page; (4) switch it OFF, return: the backdrop comes back. Pass: all four. Fail: any step wrong;
read the `[CanariIOS] Reduce Transparency published` lines over `pymobiledevice3 syslog live`.
