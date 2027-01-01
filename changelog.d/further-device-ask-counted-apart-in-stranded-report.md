### Changed - the hourly stranded-seat report counts a further device waiting for a member's device apart

A further device's admission ask now stamps its `pending` seat (`furtherDeviceAskedAt`, migration 251), so `reportStrandedDeviceMemberships` no longer reads a device that is only waiting as a seat that was never added ([reports](docs/wiki/services/chat-delivery-mls-reports.md#stranded-seats)).
