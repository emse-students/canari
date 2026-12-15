### Changed - the images the CI workflows start must carry the digest production runs

`image-digest-pins.test.mjs` now reads `.github/workflows/`: a service container or `docker run` image without a digest, or whose digest differs from the deployed compose pin, fails the gate. No deployed image changes ([wiki](docs/wiki/cicd.md#container-images-are-scanned-2026-10-23)).
