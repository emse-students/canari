### Fixed - the phone's key-package mint and forget now write the read marks with the ratchet they make durable

On the phone apps, the two native writers of key packages saved the MLS state outside the checkpoint. A cold start after one re-accused messages already read, and could make durable a frame whose row was not yet stored. Both are checkpoints now ([history-reconciliation](docs/wiki/protocols/history-reconciliation.md#a-cold-start-re-accuses-frames-it-already-read-the-mark-must-be-one-write-with-the-advance-tab-3b-measured-2026-09-08)).
