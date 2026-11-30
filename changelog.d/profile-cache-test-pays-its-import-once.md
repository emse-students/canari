### Fixed - the profile cache test no longer times out on a contended worker

Its first case carried the cold import of the whole graph behind `stores/user` and could blow its timeout in a full parallel run; the import is now paid once in a hook, outside every case. Test-only change, nothing user-visible.
