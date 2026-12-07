### Fixed - the session keeps no copy of the access token

`globalSession.authToken` was taken at sign-in and never renewed, stale after 15 minutes, and still read as a gate and passed down every media component. The copy, `setAuthToken` and the whole `authToken` prop chain are deleted: `getToken` is the one owner, and every download asks it; media that failed `unreachable` redraw when the link returns, through one shared retry ([sessions](docs/wiki/sessions.md)).
