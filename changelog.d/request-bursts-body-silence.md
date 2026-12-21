### Fixed - a read whose answer stops half way is abandoned, and a shared card names its image by its true name

A GET whose body goes silent for 30 s after its head is given up as a transport failure instead of holding a connection and the queue behind it; the shared-link head no longer carries a bare image address ([offline-and-weak-network](docs/wiki/frontend/offline-and-weak-network.md), [request-bursts](docs/wiki/decisions/2026-12-17/request-bursts.md)).
