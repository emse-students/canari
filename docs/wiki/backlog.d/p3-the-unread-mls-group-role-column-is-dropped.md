## P3 - `dm_group_members.role` promises group admins that do not exist (a held migration)

target: 1.10.2

_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.10.0; 1.10.0 holds in-flight work only)._

_2026-12-05: moved to 1.10.0 when 1.9.0 was cut to a weekly size (owner, 2026-12-05)._

**Owner, 2026-11-15** ([moderation-authority](../moderation-authority.md), decision 10): in an
encrypted group ALL MEMBERS ARE EQUAL - *"A quoi sert un role d'admin dans les groupes ? Les
communautes oui, les groupes, tout le monde est a egalite non ?"*. Removing a member stays open to
every member.

**Done (2026-12-13).** `utils/group-membership.ts` no longer writes `role`
and the entity maps it INERT (`select`, `insert` and `update` all false, the database default fills it):
fully unmapped, `tools/migration-baseline/baseline.test.mjs` diverges from the frozen baseline, which
still holds the column. `assertCallerMayMutateMembership` never read it. The code is in `prod` only
after the next release, so the column is still there. The DROP migration drops the entity property
and regenerates the baseline in the same pull request.

**Left: the held DROP, ONE RELEASE AFTER the one that unmapped the column** (a migration applies
BEFORE the rolling replacement, and a still-running old image names `role` in its INSERTs). Next
chat-delivery migration: `ALTER TABLE dm_group_members DROP COLUMN IF EXISTS role;` then
`DROP TYPE IF EXISTS dm_group_members_role_enum;`, with `-- canari:hold-for-owner`, `SET lock_timeout`,
and its approval line merged by the owner or by the lead (2026-11-03 delegation,
[cicd](../cicd.md#a-migration-the-owner-must-approve-is-held-2026-11-01)). Before writing it,
enumerate every reader of the table outside the entity (raw SQL, other services, scripts).

**Proof.** The migration's pass on dev, `migrations.lock-timeout.spec.ts`, and the grid spec todo
(`members.controller.grid.spec.ts`) turned into nothing once the column is gone.
