### Fixed - a commit can no longer make its own committer lose messages it has not read yet

The commit gate now refuses a member commit when the committing device still has queued messages old enough to become unreadable once the commit merges. The app reads its queue, then submits the commit again; a phone answering in the background leaves it to the app ([chat-delivery-mls-background-welcome](docs/wiki/services/chat-delivery-mls-background-welcome.md#the-commit-gate-refuses-a-member-commit-that-strands-the-committers-own-queue-2026-12-24)).
