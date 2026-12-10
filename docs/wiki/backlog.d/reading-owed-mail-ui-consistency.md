## Reading owed - on the Mi 9T, the Mail screens are consistent and a wrong mail password says so

target: 1.10.1

_2026-12-10: retargeted from `1.10.0` (shipped 2026-12-10)._

_2026-12-08: retargeted from `1.9.0` (shipped 2026-12-08)._

_2026-12-05: moved to 1.9.0 when 1.8.6 and 1.8.7 shipped._

_2026-12-03: moved to 1.8.6 when 1.8.5 shipped._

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

**2026-12-01, `1.8.5-alpha.3`, Mi 9T (phones lane): item 3 PASSES; items 1, 2 and 4 are not taken.** Settings > Notifications: "Notifications de nouveaux mails" has its title and hint on the left and the switch on the right, no icon and no divider between it and its neighbours ("Notifications push de suggestions" above; the section rule only below the Android line), the line "Tu peux masquer cette notification depuis les reglages d'Android ..." sits under it, and Settings, its Notifications page and the hint texts read in "tu". Item 1 is the layout of the mailbox itself and every capture of it shows the owner's mail (the lane takes none): OWED TO THE OWNER. Item 2 needs a sign-out of the owner's mailbox: OWED TO THE OWNER. Item 4 needs a new mail on the web or the iPhone.

**2026-12-05, `1.9.0-alpha.1`, Mi 9T ([sitting](../device-verification.md#the-readings-of-2026-12-05-190-alpha1-on-the-mi-9t-the-iphone-12-and-dev)): item 1 PASSES, read by geometry and not by capture.** The app header holds one avatar, and the mail header holds the hamburger and the folder title with no second avatar. Scrolled to the true end of the list (2084 rows), the last row ends 12 px above "Écrire un mail". **Still owed:** item 2 (the sign-in screen, which needs a sign-out of the owner's mailbox) and item 4 (a new-mail banner on the web or the iPhone, which needs a new mail and a client holding a school mailbox).

**2026-12-06, `1.9.0-alpha.6`, Mi 9T (the owner's mail session): item 1 PASSES** - one header with the app's avatar, the folder title and the hamburger, no second avatar. Items 2 and 4 still owed (item 3 passed 2026-12-01).
