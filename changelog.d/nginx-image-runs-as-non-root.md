### Changed - the web server image no longer runs as root

The nginx image now runs as an unprivileged user on the same port, closing the last root image of the estate (Trivy DS-0002). Nothing changes for readers ([backlog](docs/wiki/backlog.d/infrastructure-images-pins-and-dated-drift.md)).
