### Changed - held migration 272 drops the unused `spaces."openedAt"` column

Stage two of the `openedAt` drop: stage one (unmapped) shipped in 1.12.5, so the held migration `272` can remove the column ([reform](docs/wiki/spaces-and-audiences-reform.md)).
