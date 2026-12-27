# Media Service

NestJS microservice for the encrypted blob store. Runs on port **3011**.

## Responsibilities

The media-service stores and serves encrypted files:

- Accepts encrypted file uploads from clients; stores blobs in Garage (S3-compatible, formerly MinIO).
- Exposes download endpoints (authenticated for private blobs, public for profile images).
- Supports both single-shot uploads and chunked uploads for large files (max 50 MB per chunk).
- Auto-resizes public images (logos, avatars) to 512x512 WebP on upload.
- Purges media idle for 30 days (RETENTION_MS); public assets are exempt.

The service **never decrypts content** - the client provides AES-256-GCM ciphertext; the encryption key travels inside the MLS message ciphertext.

## Encryption Model

```
Client:
  - Generates random CEK (AES-256-GCM, 256-bit)
  - Encrypts file with CEK
  - Uploads ciphertext to media-service
  - Sends CEK inside MLS message ciphertext

Server:
  - Stores opaque bytes in Garage
  - Returns a mediaId
  - Never sees plaintext or key
```

## Routes

| Method | Path | Auth | Description |
|---|---|---|---|
| GET | `/api/media/limits` | none | The upload ceiling in bytes, read from the platform setting `media_max_mb` on every call ([decision](../../docs/wiki/decisions/2026-12-14/the-upload-ceiling-is-a-platform-setting.md)) - the client ASKS for it rather than being built with it |
| POST | `/api/media/upload` | JWT | Upload encrypted blob, return `mediaId` |
| POST | `/api/media/upload/public` | JWT | Upload small public image (logo), auto-resized to 512x512 WebP |
| POST | `/api/media/upload/chunk/init` | JWT | Initialize chunked upload session |
| POST | `/api/media/upload/chunk/:id` | JWT | Append chunk (max 50 MB per chunk) |
| POST | `/api/media/upload/chunk/:id/complete` | JWT | Complete chunked upload, return `mediaId` |
| GET | `/api/media/public/:id` | none | Download public asset (cached 1 year, no auth) |
| GET | `/api/media/:id` | JWT | Download encrypted blob (no-cache, owner or group member) |
| DELETE | `/api/media/internal/users/:userId` | `INTERNAL_SECRET` | Delete every blob uploaded by a user (account deletion) |
| DELETE | `/api/media/:id` | `INTERNAL_SECRET` | Delete media blob - server-to-server only |
| POST | `/api/media/internal/form-file` | `INTERNAL_SECRET` | Store a form answer's PLAINTEXT file, class `form-file` |
| GET | `/api/media/internal/form-file/:id` | `INTERNAL_SECRET` | The one read of a form file (social-service's manager-gated download) |
| POST | `/api/media/internal/form-file-purge` | `INTERNAL_SECRET` | Delete form files on a class AND owner allowlist |

The full route table, the other internal routes included, is the wiki's
([media-service](../../docs/wiki/services/media-service.md#routes)).

Client-facing `DELETE` endpoints do not exist. Blob deletion is triggered only by the 30-day idle retention sweep or account deletion via internal API.

## The index lives in Postgres (2026-12-05)

Every object's class, owner, clocks and holds, and the erased-owner record, are two tables in the estate's Postgres (migration `src/migrations/001_media_index.sql`, `DB_*` like core-service). Every read and write runs in a section (`media-index.ts`): one transaction under one advisory lock, which first applies what another replica committed, so two replicas behave as one process. The pre-Postgres `media_metadata.json` is no longer read (2026-12-26); a database with no `import` mark in `media_index_marks` refuses the boot. Since slice 2 the daily budgets' reservations and the uploads in flight are rows of `media_upload_ledger` (migration `002_media_upload_ledger.sql`), written in the section of the check; a replica's rows are released when its liveness lock (a session advisory lock on its boot id) is free, and a replica that loses that lock exits. The remaining slices before the service runs two replicas at once are in the [wiki](../../docs/wiki/services/media-state-postgres.md#moving-the-state-to-postgres-owner-2026-12-05).

## Retention: 30-Day Idle Sweep

`purgeExpiredMedia` deletes any object whose `lastAccessAt` is older than 30 days, leaving a tombstone trimmed after 90 days. Runs at boot, hourly, and on every download.

Four consequences:

- **`lastAccessAt` is refreshed on every download**, so anything still being viewed never expires (window measures idleness, not age).
- **Public assets are exempt** and permanent.
- **Account deletion reaches a user's uploads**, but message deletion deliberately does not (forwarding copies the `MediaRef`, so blobs can be cited from conversations the deleter cannot see).
- **An erased owner registers nothing afterwards**: the erasure records a keyed pseudonym of the id (HMAC under a key derived from `MEDIA_ERASED_OWNER_SECRET` under its own label) and the time first, and every upload path refuses a credential or session dating from before it with `410 OWNER_ERASED` (kept 24 h after the latest pass; a person who signs in again is not refused) ([wiki](../../docs/wiki/services/media-reclaim-and-erasure.md#an-erased-owner-registers-nothing-2026-11-24)).
- **New device or reinstall gets no media older than 30 days** - when the server responds `410` with `purgeReason = retention_expired`, the client renders an expired state.

## Startup

```bash
cd apps/media-service
bun run start:dev
```

Requires running PostgreSQL, Garage (S3 store), and configured credentials.

## Environment Variables

| Variable | Required | Description |
|---|---|---|
| `MEDIA_ERASED_OWNER_SECRET` | yes | root of the erased-owner and ledger keys; unset refuses the boot |
| `JWT_SECRET` | only while the HS256 window is open | verifies legacy HS256 tokens inside the window |
| `ACCESS_TOKEN_PUBLIC_KEY` | yes once the window is closed | core-service's ES256 public key (SPKI DER base64); the boot is refused with no key and no open window |
| `ACCESS_TOKEN_LEGACY_HS256_UNTIL` | no | `open`, or unix seconds until which an HS256 access token is still verified |
| `GARAGE_ENDPOINT` | yes | Garage host (`garage` in Compose) |
| `GARAGE_PORT` | yes | Garage S3 API port (`3900`) |
| `GARAGE_REGION` | yes | Must match `s3_region` in `garage.toml`; without it every request is refused |
| `GARAGE_ACCESS_KEY_ID` | yes | The key Garage provisions on first boot - not a second one |
| `GARAGE_SECRET_ACCESS_KEY` | yes | Its secret |
| `GARAGE_BUCKET` | yes | Bucket for both private and public blobs (default `canari-media`) |
| `MEDIA_RETENTION_SWEEP_MS` | no | Retention sweep interval (default 1 hour) |

## See also

- [Wiki: media-service](../../docs/wiki/services/media-service.md) - Full API, encryption model, retention design
- [Wiki: Storage forecast](../../docs/wiki/infrastructure/storage-forecast.md) - Media storage capacity planning
- [Wiki: Docker (Garage)](../../docs/wiki/infrastructure/docker.md) - the Garage S3 store, and the migration off MinIO
