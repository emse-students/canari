## Reading owed - the school mail opens offline from its sealed copy, and a send made offline leaves once, on the bench phones (2026-12-05)

target: 1.9.0

**Built 2026-12-05** (the P2 entry of the offline audit of 2026-11-30, [offline](../offline.md) rows 45, 46,
48, under [decision 14](../decisions/owner-decisions-of-2026-11-30.md)): the sealed device copy of the
mailbox ([mail-client](../mail-client.md) D13) and the outbox of sends and folder actions (D14). Unit
tests hold the sealing, the erasures, the replay after a kill and the single send under one `suid`.

**The reading that closes it**, with a test account whose password is remembered, on the Mi 9T and the
iPhone 12:

1. open the Mail tab online, open the inbox and two threads; turn the network off; kill the app and
   reopen it: the inbox and the two threads draw from the device, the line "Hors ligne · copie gardée
   sur cet appareil" shows;
2. still offline, flag a conversation and send a mail to the test account itself: the composer closes
   with "Pas de connexion au serveur mail : votre mail est gardé ...", "1 mail en attente d'envoi" shows;
   kill the app;
3. turn the network on and open the app: the mail leaves ONCE (one copy in Envoyés, one received), the
   flag is on the server, nothing is owed;
4. sign out of the mailbox: the device keeps no `canari_mail_local_copy` / `canari_mail_outbox` key
   (the web inspector on the desktop is enough for this step).

**What a reviewer should know** (D14): a replay after a kill DURING `SendMsg` relies on Zimbra's
`suid` memory to answer "already sent". That memory is the server's own, and its lifetime was not
measured on Partage; the replay is logged at WARN when it happens, so a duplicate report can be matched
to it.
