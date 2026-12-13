### Fixed - a pull request pushed as a draft and then made ready is armed

A push to a draft is skipped by the arming run, and `ready_for_review` then carried the previous head and handed over to "the run for the new head", which had already happened: #4798 sat green and unarmed. The ready event now judges the current head (read on both sides of the file list) and arms on it, bound by `expectedHeadOid`; any other event keeps the handoff. See [cicd](docs/wiki/cicd.md).
