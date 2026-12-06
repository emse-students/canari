## Reading owed - the school mail opens offline from its sealed copy, and a send made offline leaves once, on the bench phones (2026-12-05)

target: 1.9.0

**Built 2026-12-05** (the P2 entry of the offline audit of 2026-11-30, [offline](../offline.md) rows 45, 46,
48, under [decision 14](../decisions/owner-decisions-of-2026-11-30.md)): the sealed device copy of the
mailbox ([mail-client](../mail-client.md) D15) and the outbox of sends and folder actions (D16). Unit
tests hold the sealing, the erasures, the replay after a kill and the single send under one `suid`,
and, after the adversarial review of the same day, the uncertain send, "Reprendre" under the same
`suid`, the copy evicted for the outbox on a full storage, actions queued behind owed ones, the
parked entry and the sign-out confirmation.

**The reading that closes it**, with a test account whose password is remembered, on the Mi 9T and the
iPhone 12:

1. open the Mail tab online, open the inbox and two threads; turn the network off; kill the app and
   reopen it: the inbox and the two threads draw from the device, the line "Hors ligne · copie gardée
   sur cet appareil" shows;
2. still offline, flag a conversation and send a mail to the test account itself: the composer closes
   with "Pas de connexion au serveur mail : ton mail est gardé ...", "1 mail en attente d'envoi" shows;
   kill the app;
3. turn the network on and open the app: the mail leaves ONCE (one copy in Envoyés, one received), the
   flag is on the server, nothing is owed;
4. offline again, send one more mail, then tap "Se déconnecter": the confirmation says "1 mail en
   attente n'est pas encore parti"; cancel keeps it, confirm erases it - the device keeps no
   `canari_mail_local_copy` / `canari_mail_outbox` key (the web inspector on the desktop is enough).

**What a reviewer should know** (D16): a replay after a kill DURING `SendMsg` relies on Zimbra's
`suid` memory to answer "already sent". From the source that memory is the last 5 suids per mailbox,
in memory (a restart forgets it), and an upload lives 15 minutes; neither was measured on Partage. The
replay is logged at WARN when it happens, so a duplicate report can be matched to it; an answer that
cannot be read is never replayed alone, it is shown "Envoi incertain".

**2026-12-06, `1.9.0-alpha.6`, Mi 9T: FAIL.** An offline cold start shows no Mail tab and "La boîte mail de l'école n'est pas encore ouverte"; it does not recover when the network returns. A fix is in progress in a separate PR (branch `fix/mail-offline-cold-start`).
