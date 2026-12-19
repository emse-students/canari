### Fixed - an iPhone launched in the background by a push no longer registers

The registration gate read `document.visibilityState`, which WKWebView reports as `visible` on a background launch, so the launch registered and swept the server's envelopes. It now holds until the shell says the app is on screen (an unpublished state holds too), the same fact the mail watch uses ([as built](docs/wiki/protocols/content-free-push-wp-w5.md#a-background-launch-does-not-register)).
