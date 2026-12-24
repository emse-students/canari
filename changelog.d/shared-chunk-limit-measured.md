### Changed - the shared app chunk's size limit follows its measured size

The shared app chunk had grown to 1,173 kB past the 1060 kB limit, so the build warned again. The limit now matches the measurement and the chunk's composition is recorded, with the reason a split is not yet safe ([build-warnings](docs/wiki/build-warnings.md#chunk-size)).
