### Changed - the retired "voit les commentaires" table is dropped

`read_grant_readers` goes through a held migration (social-service 251); no server older than `1.12.3` may serve after it, and its journal lines stay ([legacy-compatibility](docs/wiki/legacy-compatibility.md)).
