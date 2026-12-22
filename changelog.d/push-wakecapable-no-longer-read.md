### Changed - the push destination reads `wakeVersion` alone; the step-1 `wake: true` registration is no longer read

`wakeCapable` is written for one more release and read by nothing, and a registration saying only `wake: true` (a build below the `1.12.0` floor) is stored at version 0 and gets the full push; the held migration dropping the column follows in the next release ([content-free-push](docs/wiki/protocols/content-free-push.md#8-rollout-and-old-clients), [legacy-compatibility](docs/wiki/legacy-compatibility.md)).
