### Fixed - "View the form" opens the form in the iOS app

The form manager's "View the form" (and the editor's "Voir le formulaire") called `window.open`, which the native WebView ignores; the form now opens in place in the app and in a new tab on the web ([backlog](docs/wiki/backlog.d/p3-ios-view-the-form-opens-nothing.md)).
