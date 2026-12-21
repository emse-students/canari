### Fixed - a refused prekey prune, a failed wasm prefetch and a dead-socket close now leave a line

The purge of orphaned prekeys no longer reports "purged" when the server refused it or was not reached, and five more empty promise handlers now log what they lost ([backlog](docs/wiki/backlog.d/browser-storage-and-frontend-hygiene.md)). A shallow query update on the calendar or the reel camera no longer counts as a navigation.
