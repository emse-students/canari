## Reading owed - an institution manages its own members (owner, 2026-12-02)

target: 1.8.5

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
`Moderer`, and the manager's attempt to remove that colleague shows the "platform admin only"
sentence; then the manager tries to leave as the last manager and is refused with the "hand the
right on first" sentence. Nothing owed to the owner.
