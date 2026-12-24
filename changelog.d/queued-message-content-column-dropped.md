### Changed - the retired `queued_message.content` column is dropped

Production holds no row in it and the log shows no read of it, so the two fallback reads and the column go (migration 243, held for the owner's approval). See [legacy-compatibility](docs/wiki/legacy-compatibility.md).
