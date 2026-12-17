### Fixed - a history answer is cut by size as well as by message count

A history bundle chunk now holds at most 1 MiB of messages, so an answer made of very long messages can no longer produce a frame too big to send ([history-reconciliation](docs/wiki/protocols/history-reconciliation.md)).
