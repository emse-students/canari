# Sending the in-app log to the team (2026-12-09)

Owner decision of 2026-12-09, under principle 1 of [principes](../principes.md) (your messages are
yours): a member can send their diagnostic log straight to the team instead of saving the file and
passing it on by hand. It is one more gesture next to the save button, never automatic.

## What the member sees

Settings > About > "Diagnostic log": the save button (the file, unchanged) and **"Envoyer mon journal a
l'equipe"**. Pressing it opens a confirmation (`showConfirm`, `settings_about_log_send_confirm`) saying
what is sent (the technical log of the device: app version, platform, dates and events), that **message
contents are never part of it**, who can read it (platform administrators only) and that it is deleted
after 30 days. Nothing is read or sent before the "Envoyer" answer. Outcomes are toasts, chosen by a
typed `AppLogSendError.failure` (`too_large`, `rate_limited`, `refused`, `transport`), never by message.

## What is sent

The text of `buildAppLogExport()` in `frontend/src/lib/utils/appLogExport.ts` - the one function the save
button also uses, so the team receives exactly the file the member could have saved, plus the version and
platform. The log is redacted line by line BEFORE it is stored on the device ([mobile](frontend/mobile.md),
`appLogRedact.ts`): content fields become `[N chars]`, e-mail addresses, JWTs, names, passwords, PINs and
keys are removed, identifiers are shortened. `appLogSend.test.ts` pins that a message text and an e-mail
address in a captured line leave only as `[N chars]` / `[email]`.

## Server (core-service, `src/platform/app-log.*`)

| Route | Who | What |
| --- | --- | --- |
| `POST /api/users/me/app-log` | any signed-in account | body `{ text, version, platform }`; 201 `{ id }` |
| `GET /api/users/admin/app-logs` | platform admin (`GlobalAdminGuard`) | the last 30 days, newest first, no text |
| `GET /api/users/admin/app-logs/:logId` | platform admin | one log as `text/plain`; the read is logged with the admin id |

Refusals carry a stable `code`: `APP_LOG_TOO_LARGE` (413, over 4 MiB in UTF-8 bytes; never truncated),
`APP_LOG_RATE_LIMITED` (429, five a rolling 24 hours per account); a malformed body is the global
ValidationPipe 400 (`SubmitAppLogDto`, no code: the client does not branch on it). The daily
count is a `count(*)` on the table itself inside a transaction holding a per-account advisory lock, so
it is durable state, survives a restart and cannot be passed by two simultaneous sends; a per-minute
throttle only stops a script hammering it.

Table `app_log_submissions` (migration `047`): `user_id`, `app_version`, `platform`, `size_bytes`, `body`,
`received_at`; no foreign key, erased with the account (`CORE_ERASURE_STATEMENTS`).

**Retention**: `AppLogRetentionService` deletes `WHERE received_at < now() - 30 days` on this table only,
at start and hourly (the shape of the other sweeps), one log line per run with the count. A late run only
moves the deletion; the clock decides nothing else.

## Reading a log (admins)

Admin console > Observatory group > **"Journaux recus"** (`/admin/app-logs`, platform administrators only):
a list (date, platform, version, size, account id) with a "Telecharger" button saving the text through
the usual save path. No new configuration or secret.

## Register and policy

Register row C40 in [register-of-processing](compliance/register-of-processing.md) and the privacy policy
(`frontend/src/routes/legal/privacy/+page.svelte`: the "Journal de diagnostic envoye" entry and the
retention row) were changed together; legal basis: consent (the confirmed gesture).
