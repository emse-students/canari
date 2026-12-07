### Changed - every Dockerfile FROM and compose image is pinned by digest, and a test holds it

The Dockerfile base images, garage and coturn are now `tag@sha256:digest` (same tags, nothing upgraded), and `image-digest-pins.test.mjs` fails on any unpinned line outside an explicit, reasoned exemption ([entry](docs/wiki/backlog.d/container-auto-update.md)).
