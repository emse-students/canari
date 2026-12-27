### Changed - the image-pin backlog entry says what is really left

Every image is pinned by digest and no service image runs as root, both asserted by `image-digest-pins.test.mjs` and `image-user.test.mjs`; only the server-only release kind and the authentik digest remain, both on owner-held files or a host ([entry](docs/wiki/backlog.d/infrastructure-images-pins-and-dated-drift.md)).
