## Reading owed - on the Mi 9T, the Mail screens are consistent and a wrong mail password says so

target: 1.8.5

_2026-12-01: moved to 1.8.5 when 1.8.4 shipped._

Built (2026-11-30): the graphic-consistency pass of the Mail tab and the Settings pages, and the
native socket's end event moved onto the data channel
([mail-client-transport](../mail-client-transport.md#the-graphic-consistency-pass-2026-11-30-184)).
Tested in vitest and `cargo test`; nothing has read it on a phone.

What closes it, on the first pre-release that carries it, on the Mi 9T (nothing is opened, sent,
moved or deleted in the mailbox; no password of anyone is typed that is not the owner's own, and a
WRONG one is a made-up string on the sign-in screen only):

1. Mail tab: ONE header (the app's, with the teal avatar), the folder's title and the hamburger under
   it, and no second avatar; scrolled to the bottom, the last row and any error line sit above the
   "Écrire un mail" button.
2. The sign-in screen (after a sign-out the owner agrees to): the password field has an eye that shows
   and hides it; a made-up wrong password says the wrong-password text, on the FIRST attempt and the
   following ones, never "Vérifie ta connexion" while the phone is online.
3. Settings > Notifications: "Notifications de nouveaux mails" looks like its neighbours (title and
   hint on the left, the switch on the right, no icon, no divider), with the Android line under it;
   the whole Settings section reads in "tu".
4. A new-mail banner on the web or the iPhone reads "Mail de <sender>".
