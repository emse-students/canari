# The Mail tab shows the common Canari header again, with a smaller title

Owner, 2026-12-09. (principle 7,
   homogeneity with the other tabs). *"L'en-tete commun oui, mais le titre 'Boite de reception' en
   enorme va devoir retrecir et changer du coup. Prends exemple sur les autres onglets, on veut
   quelque chose qui ne jure pas avec le reste."* `hidesPhoneHeader` is gone; the list title takes
   the section-title style of Discussions and Communautes (`text-base font-bold`, truncating), on
   phone and desktop, not the display face at 28 px.
   Same item, the desktop layout: *"L'espace entre les sections de l'onglet mail n'est pas le meme
   partout : il doit etre le meme que partout dans l'app."* The folder and list cards, both
   `.sidebar-panel`, were 0.375rem apart where every other pair is 0.75rem; `.sidebar-panel +
   .sidebar-panel` now carries the missing half (`mailPanelGutters.test.ts`).
