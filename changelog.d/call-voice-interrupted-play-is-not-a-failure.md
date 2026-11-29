### Fixed - a call's voice start aborted by our own code is no longer logged as a failure

`[Call] voice did not start ... interrupted by a call to pause()` was written when a newer start, or the call surface releasing its sound output, aborted the pending `play()`; those two cases now say one decision line and nothing more. Any other abort (the system or the WebView pausing the sound output during a call) is still logged as a failure and now shows "tap to hear", a tap playing the voice again; other failures are unchanged ([calls](docs/wiki/frontend/modules/calls.md)).
