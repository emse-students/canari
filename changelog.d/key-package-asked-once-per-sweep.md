### Fixed - a device with an expired key package is asked about once per sweep, not once per group

A pending invitation sweep asked the server for the same expired device again in every group it was
pending in (344 requests for one device from five clients in one production day). The answer is about
the device, so the rest of the sweep retires its rows from it
([backlog](docs/wiki/backlog.d/repeated-reads-of-the-same-answer.md)).
