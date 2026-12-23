# VSS: the first real scheme, created by the owner (2026-12-23)

**Charter**: principle 1 (a testimony is the most sensitive thing carried; nobody outside the referents
reads it) and principle 6 (kindness: a scheme only opens once it is safe to deposit in). Owner decisions,
relayed by the lead session.

- **The owner creates the school's scheme himself** in Admin > Plateforme, naming the association's salaried
  referent as root; the runbook is [vss-first-scheme](../../vss-first-scheme.md).
- **The scheme panel creates a REAL scheme by default.** The "Démonstration" switch was ON by default and
  confused the owner: an administrator creating a scheme almost always means a real one, and the confirmation
  is a danger confirmation for it. A demonstration stays one tap away, and its explanation, like the panel's
  description, sits behind an (i) pastille (the app's rule: informative text goes behind one).
- **The root is picked with the shared person search** (`UserAutocomplete`), as every other surface does,
  not with a field and a "Chercher" button of its own.
- **A real scheme waits for its pin without alarm**: before the release that carries its fingerprint, an older
  app says the scheme is "not open yet" in this version, not that the list of referents could not be verified
  (which is the wording for a chain that does not match).
- **The code is compared by two people, never copied from the server**: the root's phone shows it, the lead's
  tool prints it from the served chain, and `pin.mjs write` takes what the root READ ALOUD (`--root-reads`) and
  refuses unless it equals the computed code (20 digits per hash, so 80 bits each, and the checkpoint length).
- **"Etre prevenu d'une nouvelle activite" is ON by default** for a referent who never chose (owner,
  2026-12-23). `referent_activity` left the opt-in categories (client, chat-delivery, social-service): it
  is an ordinary opt-out category, so only an entry of the account's disabled set (the switch, off) silences
  it; `VssActivityService` tells every referent not switched off (`recipientsNotSwitchedOff`). The id stays
  push-only and in no payload. Builds 1.12.0 to 1.12.2 still send it in `enabled`: the server drops it
  instead of refusing the save. Their earlier "off" (absent from `enabled`) cannot be told from "never
  chose", which is harmless: no real scheme existed, so no real referent had chosen. The switch and its
  explanation are drawn with an (i) pastille. **Charter principle 3** (a notification is something the reader
  asks for) gives way here, knowingly: being a referent is a role the person accepted face to face, and the
  notice names nothing (title and body fixed, no actor, no payload field naming the scheme).
  Principle 1 keeps priority on the depositor screens: the two warnings a depositor must read to act safely
  (the browser keeps the address, what you tell may identify you) stay visible, and the privacy texts state
  only what the system keeps (a watched server could learn who signed; the web page comes from Canari's server).
- **Plain language on every VSS screen** (owner, 2026-12-23: "je veux SIMPLE"). No word of the machinery
  reaches a person (server, key, keystore, chain, signed, entry, Markdown): the texts say what the person
  does or what happens to them, in short everyday French. Explanations sit behind the shared (i) pastille
  (`InfoTip`, label `vss_info_label`); only what must be read to act safely stays visible (irreversible
  confirmations, the demonstration banner). The name the server gives a referent is shown as the plain name
  (no "nom donne par le serveur" label); a name the referent typed still wins. An older-app depositor is told
  to update, an error that used to say "tell the technical team" says it in one sentence with the action.
  Security model untouched (phone-only stays).
