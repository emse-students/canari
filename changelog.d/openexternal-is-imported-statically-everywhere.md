### Fixed - the build no longer prints the openExternal INEFFECTIVE_DYNAMIC_IMPORT warning

The build no longer prints the openExternal INEFFECTIVE_DYNAMIC_IMPORT warning: the four remaining dynamic importers (the locale mirror, the shop purchase button, the two form pages) import it statically, the locale mirror taking `isTauriRuntime` from the leaf `tauriRuntime`; guarded by `dynamicImportsSplit.test.ts` ([dynamic imports](docs/wiki/build-warnings.md#dynamic-imports)).
