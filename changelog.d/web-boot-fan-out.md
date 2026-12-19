### Fixed - a web tab's cold load sends far fewer requests

Profile and avatar lookups, which left in a request per tick (22 in one boot), now share one request in flight each, and the birthday read is sent once instead of three times. Main-thread stalls of 250 ms or more are now named in the in-app log ([page](docs/wiki/frontend/cold-start.md#a-boot-asks-for-ids-in-many-turns-one-round-in-flight-per-kind-2026-12-20)).
