### Changed - the retired `queued_message.content` column is dropped

The unmapped pre-MLS payload column of the delivery queue goes through a held migration (0 rows held data); no server older than `1.12.3` may serve after it ([legacy-compatibility](docs/wiki/legacy-compatibility.md)).
