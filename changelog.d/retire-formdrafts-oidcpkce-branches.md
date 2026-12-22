### Changed - the form editors and the MiConnect sign-in no longer branch on the `formDrafts` and `oidcPkce` capabilities

Both flags are `true` on both estates and older than the `1.12.0` floor: the builder always creates drafts, every sign-in sends a PKCE challenge, and the server keeps publishing both fields for older apps ([legacy-compatibility](docs/wiki/legacy-compatibility.md)).
