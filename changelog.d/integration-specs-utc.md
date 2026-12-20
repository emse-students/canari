### Fixed - the social and core integration specs run in UTC on any machine

Production runs the app and PostgreSQL in UTC and keeps instants as bare timestamps, which node-pg reads in the process zone; on a non-UTC workstation a spec could read a mark one offset past the newest message and fail ([wiki](docs/wiki/testing-methodology.md)). Jest now pins `TZ=UTC` for social-service and core-service, as chat-delivery-service already did.
