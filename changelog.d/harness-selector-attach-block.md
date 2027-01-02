### Fixed - the rig's selector self-test reads the Modal backdrop again

#5625 put an `{@attach ...}` block in the backdrop tag and turned `test-harness` red on `main`; the scan now skips brace blocks ([selector self-test](tools/cross-client-harness/archive/selector-selftest.mjs)).
