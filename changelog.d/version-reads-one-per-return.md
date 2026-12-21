### Changed - the app asks `/api/version` once per return, and an unchanged answer is a 304

A return to the app (focus, visibility and the phone's foreground edge) is now one read instead of up to five, readers that only need the verdict reuse the answer the app already holds, and an unchanged answer costs a bodiless 304 ([auth](docs/wiki/frontend/modules/auth.md#how-many-get-apiversion-a-boot-and-a-return-cost-2026-12-20)).
