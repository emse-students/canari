### Fixed - the web build prints no warnings

Three modules and `@tauri-apps/api/core` were imported both statically and dynamically, so the lazy load never split anything and Rollup warned on every build; they are static everywhere now, a test fails if one goes dynamic again, and the chunk-size limit is the measured size. See [build warnings](docs/wiki/build-warnings.md#dynamic-imports).
