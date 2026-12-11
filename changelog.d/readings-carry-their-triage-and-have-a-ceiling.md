### Changed - every reading owed carries its bucket and its procedure, and the count has a ceiling

The third triage of the readings closes the two stale or owner-only ones (116 -> 114), writes the bucket and the procedure of each remaining reading in its own entry, and adds a test that refuses a reading without them, more readings than a ceiling, and a stable version that still owes one ([campaign](docs/wiki/readings-campaign-1-10-1.md), [durable-rules](docs/wiki/durable-rules.md#release-and-ci---cicd)).
