### Fixed - a global admin no longer gets the agenda red dot or notice for an event a manager already holds

The agenda count, its badge frame, the proposal notice and its bell row reach the platform admin only
when no active event manager holds the event; `/admin/agenda` still lists everything
([decision](docs/wiki/decisions/2026-12-16/global-admin-agenda-badge-only-without-a-manager.md)).
