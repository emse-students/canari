## P3 - bench-build flags: a refused iOS wake, and a strict read of the wipe

target: 1.12.0

Two gaps left by the #4974 readings ([readings](../device-readings-1-11-2-alpha-1.md)):

- a bench-build flag forcing the iOS notification extension's fetch to be refused, so the refused wake is readable without making the dev host unreachable while APNs still arrives;
- a `bench_native_store list` or applog route to read the factory wipe strictly: `graine_seeds` is excluded from backups and no `[RESET]` line was captured, so the wipe was only PASS-weak.
