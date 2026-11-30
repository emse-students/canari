## P2 - dev's mail relay answers "unreachable", so the mail sign-in's refusal paths cannot be read on dev (read 2026-11-30)

target: 1.8.5

**Seen on `1.8.4-alpha.4`, Mi 9T, dev, account `alpha`**: a made-up address (`@etu.emse.fr`) and password
submitted to the mail sign-in ([#4279](../mail-client-transport.md)) end on "Le serveur mail ne repond pas.
Verifie ta connexion." - the typed `unreachable` transport error, not a refusal. The relay is therefore
not answering on dev (not deployed, switched off, or unreachable from the app's origin: this reading did
not tell which). Three readings wait on the answer: the invalid-password message, the MiConnect link
shown after a 4005 refusal, and the composer's full-screen "Ecrire" (which needs a signed-in mailbox, so
needs a real one - the lead never signs a real mailbox in).

**What closes it**: find out whether dev is meant to run the relay ([mail-client-transport](../mail-client-transport.md));
if so, restore it and re-read the refusal with a made-up address; if not, name the estate where those two
readings can be taken (the rig's local estate, or production once the owner reads it) and move them there.
Readings: [device-verification](../device-verification.md#the-readings-of-2026-11-30-184-alpha4-build-100800404-minesweeper-the-mail-sign-in-miconnect).
