## P3 - the iOS volume buttons do not reach the in-app camera: withdraw the iOS half of the volume shutter

target: 1.10.2

_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.10.0; 1.10.0 holds in-flight work only)._

_2026-12-05: moved to 1.10.0 when 1.9.0 was cut to a weekly size (owner, 2026-12-05)._

**Read 2026-11-15 on the iPhone 12** (TestFlight `1.6.12-alpha.2`, iOS 27, dev). With the camera open from the composer the log shows `[CanariCamera] AVCaptureEventInteraction installed on the WebView` and `[CanariCamera] armed by the page`. Three volume presses (down, down, up) were then delivered through the device's own button path (SpringBoard logged `VolumeDecrease` and `SBVolumeControl -- volume decrement`): the system volume moved by one step each time, the volume button client being WebKit's capture session, and **no `volume button down` / `up` line came from Canari**. That is the open question of the camera entry (entry deleted 2026-11-15) answered in its own terms: WebKit's `getUserMedia` capture does not count for `AVCaptureEventInteraction`, so the iOS half does nothing a member can use and also changes the volume while the camera is up.

**To do:** withdraw the iOS half as the entry said it would be, not patch it: remove the `AVCaptureEventInteraction` install and the `CanariCamera` arm/disarm bridge from `canari_ios.mm`, keep Android's, and let the docs say that iOS has no volume shutter. Remove the iOS volume lines from the readings owed.
