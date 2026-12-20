## P1 - sealed community state, slice E1b: the writers, behind the floor carrying E1a

target: 1.12.1

_2026-12-20: BUILT in its pull request, writers OFF (`SEALED_STATE_WRITER_ENABLED`, social-service, off by default; the client asks the records answer's `writerEnabled` first). What is left is the ACTIVATION, in the order the owner decided ([decision](../decisions/2026-12-20/the-sealed-state-writer-switches-on-after-the-floor-1-12-0.md)): the floor `1.12.0` on dev, the switch on dev, the floor on production, then the switch on production with the privacy policy. The entry is deleted the day the switch is on in production._

The write path of the sealed community state ([the design](../protocols/sealed-names-slice-e1-design.md), [as built](../protocols/sealed-names-slice-e1-protocol.md#11-e1b-as-built-2026-12-20)): `PUT` pending, distribute, `POST confirm`, a durable intent journal resumed at boot, the writers (a salon rename, a salon creation, a role label, a community creation, each `origin: authored`), the revision columns, the counter bound, and the bound on an erased minter's records (30 days).

What is still owed, with the activation:

- **The public privacy policy changes WITH the switch in production** (its "Communautes et salons" row says the server knows the names; the register row C4 already declares `sealed_state_records`). Drafted wording, French, for `frontend/src/routes/legal/privacy/+page.svelte`: *"Les messages de salon sont chiffres de bout en bout. Le nom des communautes et des salons et les libelles des roles sont aussi chiffres : le serveur n'en conserve qu'une copie qu'il ne peut pas lire, en plus de la copie en clair que les versions plus anciennes de l'application lisent encore, supprimee a terme. Ses membres et les accuses de lecture affiches dans un salon restent connus du serveur."* The plaintext copy stays until E3, so the sentence says so.
- **The slug of a community is never edited after creation today** (`updateWorkspaceColumns` writes only the image and the history rule), so `plain_rev_state` has no bump site; the day a community rename exists it must bump it and write a record.
- **A write from a follower tab is skipped** (logged `not the leader`): a seal mints and distributes with the leader's MLS state. The mirrored heal (its own step between E2 and E3) covers what an old client or a follower wrote.
- **An old client's rename over an authored record**: a mirrored record never replaces an authored one by REFUSAL (it would bring the OLD name back at E3); the old client's plaintext write bumps the kind's revision, the record's `based_on_plain_rev` falls behind, and the plaintext stays the readers' authority while it is newer. How the divergence is settled (the mirrored heal, labelled `mirrored`, sequential, from the leader tab only) is its own step between [E2](p1-sealed-community-state-e2-the-readers-move-to-the-device.md) and E3, and E4 stays blocked on a measured proof that each record is current and was opened by a device other than its writer.

Principle 1 of [Nos principes](../../principes.md) is why it stays P1.
