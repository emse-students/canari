# A form creator may tick "scelle": the answers are encrypted for the form's managers

Owner, 2027-01-02, during the refresh of [what the server sees](../../../user-guide/ce-que-voit-le-serveur.md).
Charter principle 1 ([Nos principes](../../../principes.md)): what a member answers should not be readable
by the server when nothing needs the server to read it.

A form creator can tick "scelle". The answers are then encrypted for the form's managers and the server
stores only ciphertext. Such a form takes no payment, has no limited places and no server statistics,
since each of those needs the server to read the answers.

**Planned, not built.** The public page lists it under what is planned, with no date.

The owner chose `1.12.7` for it, as a security fix. The work, and a written plan (no code) for hiding who
answered, is the [sealed forms entry](../../backlog.d/sealed-forms.md).
