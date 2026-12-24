### Changed - the retired `queued_message.content` column is unmapped, and a drop of a still-mapped column now fails a test

The two fallback reads and the entity field are gone (production holds no row in it); the column drop is its own later release ([backlog](docs/wiki/backlog.d/drop-queued-message-content-column.md)), and `migration-drop-column.test.mjs` enforces the unmap-then-drop rule ([durable-rules](docs/wiki/durable-rules-release-deploy.md)).
