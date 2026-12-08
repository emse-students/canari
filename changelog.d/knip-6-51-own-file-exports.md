### Changed - nine exports read only by their own file lose their `export`, for knip 6.51

The upgraded dead-code tool now reports an export used only in its own file; they were never needed, and the baseline stays ([dead-code](docs/wiki/dead-code.md#knip-651-sees-exports-used-only-inside-their-own-file-2026-12-08)).
