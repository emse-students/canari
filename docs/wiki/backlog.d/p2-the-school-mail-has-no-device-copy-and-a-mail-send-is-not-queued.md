## P2 - the school mail opens on nothing offline, and a mail send is lost to a kill; keep an encrypted copy and queue the send (2026-11-30)

target: 1.9.2

_2026-12-05: moved to 1.9.2 when 1.9.0 was cut to a weekly size (owner, 2026-12-05)._

**Found** by the offline audit of 2026-11-30 ([offline](../offline.md) rows 45, 46, 48). Decision 14 of
[owner-decisions-of-2026-11-30](../decisions/owner-decisions-of-2026-11-30.md) allows school mail on the
device: an ENCRYPTED copy of the latest ~50 mails per folder, plus drafts and pending sends, erased at
sign-out and at account deletion. **Built in 1.8.5**: what is being typed is kept sealed
(`lib/mail/mailLocalDraft.ts`), so a kill no longer loses it.

**Still to build**: (1) the copy of the lists and opened threads, sealed under the device key like the
remembered password and listed in the allowlist of `mailLocalData.ts`; (2) the folder actions (flag,
move, trash, read) as SET writes on the owed-write base once the cache exists; (3) the queued SEND: the
message carries its own `suid`, so a replay is idempotent, but the SOAP call needs the sealed password
and a relay session at replay time, so it can only be queued when "Retenir" was ticked - otherwise it
says so. Do not queue what cannot be replayed.
