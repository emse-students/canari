### Fixed - a reaction made from the Android or iOS app now notifies the message's author

The reaction push called a relative `/api/mls/notify-reaction`, which on the phone apps resolved against the app's own asset server (answering 200) so no request ever reached the API; only web reactors notified. It now uses the delivery base, and `apiFetch` refuses any relative url with a typed error ([content-free-push](docs/wiki/protocols/content-free-push.md)).
