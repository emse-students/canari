### Changed - the push registration no longer writes the old `wakeCapable` flag

The server decides every wake on `wakeVersion` alone since 1.12.2, and now stops writing the redundant `wakeCapable` column too; the column itself is dropped by a held migration one release later ([legacy-compatibility](docs/wiki/legacy-compatibility.md), [content-free-push](docs/wiki/protocols/content-free-push.md#8-rollout-and-old-clients)).
