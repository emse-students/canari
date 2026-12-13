### Removed - iOS: the volume-button shutter of the in-app camera

It never received a press (WebKit's capture does not count for `AVCaptureEventInteraction`) and moved the system volume under the camera. The iOS half is removed, Android keeps its own, see [screen-orientation](docs/wiki/frontend/screen-orientation.md#the-volume-keys).
