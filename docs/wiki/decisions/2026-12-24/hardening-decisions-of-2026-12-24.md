# Hardening decisions of 2026-12-24: quiet for the ordinary user, proof for the expert

Owner, 2026-12-24, after an audit of the trust boundaries of the platform. Charter principles 1 (your
messages are yours), 2 (the essential is never lost) and 7 (simplicity) are the ones touched.

## The standing principle

*"Je veux que l'utilisateur lambda soit le moins aggressé par tous ces trucs de sécu, ça doit rester notre problème en interne. On prend les décisions pou un utilisateur qui nous fait confiance. Pour les connaisseurs, on peut effectivement mettre des empreintes etc."*

Meaning: no security banner and no new friction for an ordinary user. Verification material
(fingerprints, hashes) exists for experts who look for it, and is never pushed at anyone.

## The decisions (each the recommended option)

- **(a) Device fingerprints kept locally.** Each device keeps the fingerprints of its own account's
  devices and warns on an unknown key, without trusting the server's device list, with no added step.
  Built 2026-12-25: [device fingerprints](../../protocols/own-device-fingerprints.md).
- **(b) Automatic device cross-signing** through an account key unlocked by the existing Canari PIN. No
  number to compare. Kept in its current order, after the sealed community names chantier. Entry:
  [cross-signing](../../backlog.d/hardening-automatic-device-cross-signing.md).
- **(c) Published build hashes of the web client**, for experts. No banner, no restriction of web
  messaging. Entry: [build hashes](../../frontend/web-build-hashes.md).
- **(d) Access tokens signed with an asymmetric key**, only the auth service holding the private key.
  Entry: [asymmetric tokens](../../backlog.d/hardening-asymmetric-access-token-signing.md).
- **(e) Database backups encrypted before leaving the host**, the key held off the host. Built for `1.12.4`:
  [encrypted offsite copy](../../infrastructure/backup.md#encrypted-offsite-copy-2026-12-24). The
  local archive stays plain, by the owner's word ("Chiffrer avant la copie").
- **(f) Every push in wake mode** (salons and social too, Android and iOS), wake mode becoming the
  client default, so push providers carry no content. 
  [wake mode everywhere, built 2026-12-24](../../protocols/content-free-push-2026-12.md#12-every-push-in-wake-mode-owner-2026-12-24); the full-path retirement was WP-W7, built 2026-12-27 and shipped with `1.12.5` ([section 15](../../protocols/content-free-push-2026-12.md#15-no-full-push-exists-any-more-owner-2026-12-27)). **Built further 2026-12-25 ([section 13](../../protocols/content-free-push-2026-12.md#13-the-switch-is-gone-2026-12-25)):** wake is the app's normal behaviour for every device that declared it, the estate switch is removed, and no push names a salon (the two `channel_read` pushes included).
- **(g) A discreet "Ce que voit le serveur" page** linked from the privacy policy, never pushed to
  users, and no user-facing text says "chiffre" where the server holds the key. Entry:
  [what the server sees](../../../user-guide/ce-que-voit-le-serveur.md), built 2026-12-24.
- **(h) Kept as they are:** the association vault, the personal notepad, the Lydia key storage. The
  notepad key stays server-side by design so a forgotten PIN never loses notes (principle 2); its code
  comment and the vault description now say exactly that.
