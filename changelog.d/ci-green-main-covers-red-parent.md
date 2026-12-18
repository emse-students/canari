### Fixed - a green `CI passed` on main no longer hides a red parent

On a push, the CI change-set is measured from the nearest main commit whose own CI was green, not from the parent, so a docs-only commit after a red one still runs the jobs the red one skipped ([cicd](docs/wiki/cicd.md#a-green-on-main-covers-everything-since-the-last-green-2026-12-18)).
