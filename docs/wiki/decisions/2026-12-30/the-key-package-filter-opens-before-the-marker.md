# The server stops serving old KeyPackages first, the conversation-kind marker follows

First census reading, 2026-12-30, production, read-only, NOT ZERO: one-time served 54319 lacking the type 52993; fallback
served 1071 lacking 969. The old packages expire by themselves in 84 days (late March). Asked what to do, the owner chose
*"Retirer les anciennes clés côté serveur"*.

Consequence: `KEY_PACKAGE_KIND_FILTER_OPEN` flips FIRST and ALONE (non-destructive: no row is deleted, clients republish at
their next connection) in `1.12.6` (stable 2027-01-09); the census is read before and after (2027-01-10, 2027-01-17); the
marker `CONVERSATION_KIND_MARKER_OPEN` flips in `1.12.8` (stable 2027-01-23) once the census reads ZERO twice a week apart.
Details and what an inviter sees: [the entry](../../backlog.d/dm-marker-signed-in-the-group-context.md#the-flip-sequence-owner-2026-12-30-and-the-first-census-reading),
[legacy-compatibility](../../legacy-compatibility.md#2026-12-26---groups-marked-with-the-conversation-kind-are-held-back-until-every-client-advertises-the-capability).
Charter principle 2 (the essential is never lost): nothing is deleted.
