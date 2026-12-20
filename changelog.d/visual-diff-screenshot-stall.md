### Fixed - the visual-diff shooter no longer reloads over an unfinished PIN unlock, and a stalled screenshot reports why

The CI job "Visual diff - shoot" failed on 21% of runs with a screenshot that never answered, always on the first picture after the PIN unlock. The unlock is now finished by proof before the reload, and a stall names the page's state ([measurements](docs/wiki/frontend/demo-mode.md#a-screenshot-that-never-answers-what-the-ci-logs-say-and-what-the-shooter-now-reports-2026-12-20)).
