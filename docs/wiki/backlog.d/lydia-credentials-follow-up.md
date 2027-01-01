## P2 - Lydia: measure whether the private token can be checked without side effect

target: 1.12.6

The screen that manages every Lydia credential is built and shipped ([decision](../decisions/2026-12-23/lydia-credentials-in-platform-admin.md), migration 244). The env pair and its one-shot seed are removed (2026-12-25, owner: the platform admin manages everything Lydia directly, as a recovery power): the vault is the only source, and a boot or a read that finds no Provider public token logs one ERROR (payments off until an admin pastes the pair on Admin > Plateforme).

**Remains - measure on homologation** whether `business/addcashier` with a good signature over an UNKNOWN `vendor_token` answers 102 and a wrong signature 444 (the signature checked before the vendor): if so the Provider private token gets a side-effect-free check, and the screen stops saying "non verifiable". Not decidable from code or tests: it needs live calls with the homologation Provider pair. The decisive line is in place: every `business/addcashier` call logs ONE line, `[LYDIA-PRIVATE-TOKEN-CHECK] business/addcashier answered <code>` (endpoint and Lydia's code only: no token, signature, phone, association or amount).

**Reading procedure** (dev, homologation; read the core-service log after each step):
1. Control: add a Responsable on an association whose Business is a real homologation one, with the right private token pasted: expect `answered 0`.
2. Wrong signature, known vendor: paste a made-up Provider private token on Admin > Plateforme, repeat the add: `answered 444` means the signature is checked. Paste the right one back.
3. Good signature, UNKNOWN vendor: on dev only, set an association's Business vendor token to a made-up value (dev database, fictional seed), repeat the add with the right private token: `answered 102` or `103` means the signature passed BEFORE the vendor lookup, and the private token can be checked with an add on a made-up vendor (it can never grant anything). `answered 444` means the vendor is looked up after, or the signature covers the vendor: no side-effect-free check exists, keep "non verifiable" and delete this entry.
4. Write the three codes in `docs/wiki/lydia-api.md` and delete or build accordingly.

**Not built here:** the owner's wider decision (the platform admin dissociates a Business, validates one and sets the Responsable directly, as a recovery power) is for the entry that owns those screens; this one only holds the measurement.

**Readings owed** (dev, then production after the stable): the screen lists every association Lydia account with its key status; "Tout verifier maintenant" ends with the real counts; replacing the public token with itself is accepted, a made-up one is refused and the previous stays; payments still go through; an estate whose vault is empty logs the ERROR at boot until the pair is pasted.
