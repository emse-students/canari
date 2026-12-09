## P2 - The Minesweeper move log is sent and stored packed

target: 1.10.0

In flight (pull requests 4660 and 4661): a 40 KB body was refused with a 403, so the log is sent packed and migration 204 packs the stored ones. Deleted by the pull request that merges last.
