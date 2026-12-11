## Reading owed - an institution manages its own members (owner, 2026-12-02)

target: 1.10.1
reading-bucket: C
reading-also: G
reading-when: now
reading-fixtures: dev fixture map (dev-environment.md): "Institution Banc Evenements" with Canari Test Delta (manager, W5) and Canari Test Zeta (colleague, W9); platform-admin seat W1 or W4; read-only production SQL
reading-procedure: The admin gives a member the manage-members right; as that member add a colleague as publishing in its name, change rights, remove them; PASS = no Moderate box and no Danger section. The admin gives the colleague Moderate; PASS = no remove button for them. As last manager try to leave; PASS = refused with the hand-the-right-on-first sentence. Production read-only count of institution rows holding POST_AS_ASSO (1 at writing) and MODERATE (128) now and a week later; PASS = any MODERATE row is one the platform admin seated.

_2026-12-11: triaged, see [the readings campaign](../readings-campaign-1-10-1.md); the lines above are the bucket and the procedure, the page is the index._

_2026-12-10: restored; the lead takes this reading on the bench (owner, 2026-12-10: zero readings owed; a takeable reading is done, never deleted)._

_2026-12-10: retargeted from `1.10.0` (shipped 2026-12-10)._

_2026-12-08: retargeted from `1.9.0` (shipped 2026-12-08)._

_2026-12-05: moved to 1.9.0 when 1.8.6 and 1.8.7 shipped._

_2026-12-03: moved to 1.8.6 when 1.8.5 shipped._

Built 2026-12-02 (`feat/institutions-manage-their-members`): the platform-admin-only rule on an
institution's roster is gone, and its own `MANAGE_MEMBERS` holders manage it as an association's
bureau does, under the grant ceiling and the last-manager guard
([association-permissions](../association-permissions.md#an-institution-manages-its-own-members-owner-2026-12-02),
[decisions](../decisions/owner-decisions-of-2026-12-02-institution-members.md)).

The reading that closes it, on dev with test accounts, once the pre-release carrying it is installed:
the platform admin gives one member of a test institution `Gerer les membres` from its roster; that
member (not an admin) opens the institution's Membres section, adds a colleague as `Publie en son
nom`, changes the colleague's rights, removes them, and sees no box for a right it does not hold
(`Moderer` in particular), and no Danger (archive) section; the platform admin gives the colleague
`Moderer`, and the manager's roster then draws no remove button for that colleague; then the
manager tries to leave as the last manager and is refused with the "hand the right on first"
sentence. On production, read-only and in aggregate, count the institution rows holding
`POST_AS_ASSO` (1) and `MODERATE` (128) on the day the stable ships and a week later: a rise in the
first is the institutions' managers using the right; any row in the second must be one the platform
admin seated. Nothing owed to the owner.

**Procedure for the lead (2026-12-10: the bench, the web and dev).**

1. On dev (web), the platform-admin seat gives one test-institution member `Gerer les membres`; as that member add a colleague as `Publie en son nom`, change rights, remove them. PASS: no box for `Moderer`, no Danger (archive) section.
2. The admin gives the colleague `Moderer`: PASS the manager's roster draws no remove button for that colleague.
3. The manager tries to leave as last manager: PASS refused with the "hand the right on first" sentence.
4. Production, read-only aggregate: count institution rows holding `POST_AS_ASSO` (1 at writing) and `MODERATE` (128); re-read a week after the stable. PASS: any MODERATE row is one the platform admin seated.
