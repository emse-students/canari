### Fixed - the Android mail watcher reconnects when the network returns, not when its backoff ends

The wifi came back 3 ms after a failed wait and before its pause began, so the wake signal reached nobody and the watcher slept 128 s on a live network; the validated-network arrival is now kept as state and read by the pause ([mail-client-transport](docs/wiki/mail-client-transport.md)). The recheck log now says `group summary` and the flood notice's own line no longer prints a misleading count.
