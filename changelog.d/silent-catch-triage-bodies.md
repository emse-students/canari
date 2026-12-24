### Fixed - three refusal-body reads and the connection-sync queue wait no longer swallow in silence

The device-binding 400/403 body, the device key-package 404 reason and the wait for the message queue at
connection sync ended in an empty handler. They now log what was lost (`readJsonBody`, `swallowed`); the silent-catch
ratchet falls by four ([backlog entry](docs/wiki/backlog.d/browser-storage-and-frontend-hygiene.md)).
