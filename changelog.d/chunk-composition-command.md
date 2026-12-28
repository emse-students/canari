### Added - the composition of a built chunk is a command

`bun tools/chunk-composition/composition.mjs <built client dir> --limit <kB>` prints what the biggest chunks hold by source size and fails over a limit, so the shared-chunk split can be measured the same way every time ([build-warnings](docs/wiki/build-warnings.md#chunk-size)).
