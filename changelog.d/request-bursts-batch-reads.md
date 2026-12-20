### Changed - fewer distinct requests when a screen opens: role permissions, live cards, shared-post previews

The community admin panel no longer reads each role's permissions one by one (they come with the workspace read), the live cards take the association from the cached catalogue, and the shared-post and campus-trend previews of one screen leave as one `POST /api/posts/by-ids` ([decision](docs/wiki/decisions/2026-12-17/request-bursts.md)).
