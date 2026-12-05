## P2 - a payment, a booking, a seat-capped form, an admin action, a call or an MLS member add fails after the tap offline; it must say "needs a connection" before it (2026-11-30)

target: 1.9.2

_2026-12-05: moved to 1.9.2 when 1.9.0 was cut to a weekly size (owner, 2026-12-05)._

**Found** by the offline audit of 2026-11-30 ([offline](../offline.md) rows 7, 33, 34, 37, 53 and the
seat-capped half of 31). Outside chat, posts and the forms builder no screen reads `connectivity` at
all: each attempts the request and maps the failure to a sentence AFTER the member invested the effort.

**These are VERDICTS, so they cannot be queued honestly**: a payment needs the processor's live answer,
a booking or a seat is granted or refused by the server, a moderator or admin acting on a stale copy is
worse than not acting, a call needs a live peer, adding an MLS member needs the peer's KeyPackage and a
server-ordered commit. The rule (decision 12 of
[owner-decisions-of-2026-11-30](../decisions/owner-decisions-of-2026-11-30.md)) is then to say so UP FRONT.

**What a fix has to say**: one shared pre-flight read from `connectivity.isOffline` - the control disabled,
or a sentence in place of it ("needs a connection"), Paraglide strings - applied to those screens, with
a test per screen. It never spins and never fails silently after the tap.
