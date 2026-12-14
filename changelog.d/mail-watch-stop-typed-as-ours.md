### Fixed - the mail watch's own stop is no longer logged as a failed SOAP POST

A stop ordered on a connection that had already ended another way was not recorded as ours, so the cut long-poll was warned as `HTTP ended: inside a line` (51 times in one phone log). The order is now its own fact and types the cut as ours. See [mail transport](docs/wiki/mail-client-transport.md).
