## P2 - Canari uses one MiGallery key per purpose

target: 1.10.2

_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.9.1; 1.10.0 holds in-flight work only)._

`MIGALLERY_API_KEY` is read by core-service (the avatar proxy) and by chat-delivery (album previews),
so narrowing it for one purpose breaks the other: on 2026-12-06 it was narrowed to `preview` and every
avatar fetch got a 403 for 18 minutes ([the avatar proxy](../services/core-service.md#the-avatar-proxy)).

**State (code shipped, owner steps owed).** The services read their own variables and fall back to the
shared key with a boot WARN ([legacy-compatibility](../legacy-compatibility.md#the-shared-migallery-key-2026-12-06)).
**Owed by the owner (a human gesture):** (1) create two keys in MiGallery's `/admin/api-keys`, `avatars`
and `preview` reach; (2) set the GitHub secrets `MIGALLERY_AVATAR_API_KEY`, `MIGALLERY_PREVIEW_API_KEY`
and `DEV_MIGALLERY_AVATAR_API_KEY`; (3) deploy; (4) delete the old key and its secrets, then the lead
removes the fallback and this entry. Order in `infrastructure/MIGRATION.md`.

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
