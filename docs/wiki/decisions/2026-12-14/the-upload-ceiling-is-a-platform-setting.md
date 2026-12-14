# The upload ceiling is a platform setting, 200 MB by default (2026-12-14)

**Charter**: principle 7 (simple: ONE place for a number, not a code setting plus a platform setting) and principle 8 (made to last: a ceiling an admin moves without a deploy), [principes](../../../principes.md). Owner decision, recorded so it is not asked again.

**The largest upload is ONE platform setting, `platform_config.media_max_mb`, and the environment
variable is gone.** Owner, verbatim: *"Je veux une limite reglable dans les reglages plateformes,
pour ne pas avoir un reglage code et un reglage plateforme. Et sinon, 200Mo c'est pas mal. C'est
une borne maximale, pas un objectif, le but c'est de ne jamais les atteindre quand meme, sinon ca
charge le serveur."* It applies to ALL files (posts, messages, documents).
- **Default 200 MB, bounds 10 to 1000 MB** (SQL CHECK of migration 049, core DTO, social relay,
  media hard maximum and the admin form agree, held by `mediaMaxMbAgree.test.ts`). Both estates
  ran `MEDIA_MAX_SIZE_MB=50` before; that variable, `POLICY_MAX_MEDIA_MB` and `CONFIGURED_MAX_MB`
  are deleted, so a leftover value in an `.env` is ignored.
- **Read per request, no cache with a clock.** media-service has no database: it asks
  social-service's internal relay (`/api/internal/media-limit`, the shape of the lives switch) at
  every upload decision and `GET /api/media/limits`, and answers `503` when the relay is down,
  never a default (a fallback is a signal, not a path). A change at `/admin/platform` is
  journaled in `platform_config_changes` like every other field and holds from the next request.
- **It is a ceiling, not a target**: the admin page says so. The goal is never to reach it, every
  large upload loads the server.
- **The session route carries large files; the single-shot route is small by design.** The client
  uploads a file over 8 MiB in 8 MiB parts through upload sessions, which enforce the platform
  ceiling per request. `POST /media/upload` (files under 8 MiB) is bounded by a small multer cap
  (`SINGLE_REQUEST_MAX_BYTES`, 10 MiB, the host's own body limit), refused on Content-Length before
  buffering, and by nginx `client_max_body_size 100m`; the handler still checks the platform ceiling
  with a `413`. The legacy chunk route (50 MB per chunk) is a per-chunk bound. So no bound sits
  between a 200 MB file and its sessions, and a single request never buffers more than 10 MiB.
- Mechanism: [media-service](../../services/media-service.md#the-upload-ceiling-is-one-number-and-the-box-publishes-it-2026-09-24).
