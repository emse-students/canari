### Fixed - the sealed copies of group and salon names are removed at every sign-out, even if the app is killed

`channel_names.json` was removed by a fire-and-forget call from the WebView, so a killed app or a failed call left the owner's own names on disk. Rust's own sign-out (`end_push_registration`) now removes it, the sign-out awaits the WebView's removal, and the table declares it `Removed` instead of `Kept` ([page](docs/wiki/protocols/sealed-names-slice-e2-cd.md)).
