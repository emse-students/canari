### Changed - every commit-bearing gesture asks one host which tab runs it

No behaviour change: the in-page host is the leader-tab model as it stands, and 33 gestures that
read that model's facts directly now ask it instead, so the browser-wide MLS worker can take the
host's place in a later change ([mls-shared-worker](docs/wiki/frontend/mls-shared-worker.md#the-gesture-host-a-step-of-slice-3-between-pull-requests-2-and-3-2026-12-06)).

Two tests now prove it: every gesture kind is handed over through the host, and two tabs of one account never both reach a commit for a group (the central guard is mutation-checked).
