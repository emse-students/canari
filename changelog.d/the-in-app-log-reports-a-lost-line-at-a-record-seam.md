### Added - the in-app log's export header says how many lines went missing between two stored records

Each line carries a per-session sequence number and each record its first and last, so a loss at a seam is counted (`lines missing at a record seam`) instead of inferred from a hole in a pulled ring ([mobile](docs/wiki/frontend/mobile.md#a-line-lost-at-a-record-seam-is-counted-not-inferred-184)).
