## P1 - Sealed forms: the answers are encrypted for the form's managers

target: 1.12.7

Owner, 2027-01-02, chosen for `1.12.7` as a security fix ([decision](../decisions/2027-01-02/a-form-creator-may-seal-the-answers.md)). Charter principle 1 ([Nos principes](../../principes.md)).

### (a) Build

- A form creator may tick "scellé" (the label goes through Paraglide).
- The answers are encrypted on the respondent's device for the form's managers, reusing the VSS sealing ([VSS dossiers](../protocols/vss-dossiers.md)) with hybrid X-Wing keys (the change to X-Wing is pull request #5624: build on it once merged).
- The server stores ciphertext only. Such a form has no payment, no limited places and no server-side statistics. Managers decrypt on their device.
- **A deep review is required** (crypto and key storage).
- The public page ([what the server sees](../../user-guide/ce-que-voit-le-serveur.md)) moves its line from "planned" to built in the same pull request (the privacy policy and the register carry no "planned" line, and describe sealed forms once built).

### (b) Plan only, no code

A written plan for:

- blind-signed one-time tokens, so that WHO answered is hidden even from a compromised server (anonymous submission without a session);
- what elections would need on top: one voice per person and a verifiable count.

The owner decides, once the plan is written, whether to build it before or after the final version.
