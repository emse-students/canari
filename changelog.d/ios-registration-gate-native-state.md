### Fixed - an iPhone launched in the background by a push no longer registers

The registration gate read `document.visibilityState`, which WKWebView reports as `visible` on a background launch, so the launch registered and swept the server's envelopes. It now reads the native on-screen state, the same fact the mail watch uses ([as built](docs/wiki/protocols/content-free-push-wp-w5.md#a-background-launch-does-not-register)).
