### Fixed - a deploy no longer prunes the images and containers of the other tenants of its host

The deploy's housekeeping ran `image prune -af`, `container prune -f` and `builder prune -af` on a shared daemon and took a co-tenant's rollback images; every prune is now scoped to Canari's compose project, image label or release names, keeping 3 stables and 3 pre-releases per repository, and a test refuses any unscoped prune or unlisted removal by name ([cicd](docs/wiki/cicd.md#housekeeping-only-what-canari-owns-2026-12-03)).
