## P2 - Canari uses one MiGallery key per purpose

target: 1.9.1

`MIGALLERY_API_KEY` is read by core-service (the avatar proxy) and by chat-delivery (album previews),
so narrowing it for one purpose breaks the other: on 2026-12-06 it was narrowed to `preview` and every
avatar fetch got a 403 for 18 minutes ([the avatar proxy](../services/core-service.md#the-avatar-proxy)).

**What closes it:**

1. Two environment variables, `MIGALLERY_AVATAR_API_KEY` (core-service only) and
   `MIGALLERY_PREVIEW_API_KEY` (chat-delivery only), in `infrastructure/docker-compose.prod.yml` and the
   dev compose, with `infrastructure/MIGRATION.md` updated (the secrets table and the bootstrap lines).
   The old name is read as a fallback by NEITHER service once both exist: a service that cannot find its
   own key says so at boot.
2. Each key scoped on the MiGallery side, `avatars` and `preview`, once MiGallery ships its `avatars`
   reach. Until then the avatar key keeps the scope it has, and nothing is narrowed.

**Proven by** a boot spec per service (each refuses to start serving its purpose without its own key),
and one production reading: avatars and album previews both answer after the split, and revoking one key
leaves the other purpose working.
