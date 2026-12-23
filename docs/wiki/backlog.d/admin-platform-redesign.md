## Redesign `/admin/platform` as a hub of sections (owner, 2026-12-23)

target: 1.12.4

The page carries about twenty blocks in one form with one Save, plus the Lydia terms, the signalling
schemes and the journal. The design and the full inventory are in
[admin-platform-redesign](../frontend/admin-platform-redesign.md): a six-row hub (urgence, paiements,
fonctions, donnees, annonce, dispositifs de signalement) plus the journal, one sub-page per section, each
saving only its own fields, room left for the Lydia credentials screen
(`feat/lydia-credentials-admin`). No build until the owner answers.

**Open questions for the owner** (recommended option first):

1. Layout. (a) A hub with one sub-page per section, like association settings (recommended); (b) one
   page with sticky tabs; (c) one page with collapsed groups and a search box.
2. Obsolete switches. (a) Delete a rollout switch, with its dead branch, the release after its value has been
   final for a full stable, keeping only calls, lives, mail and payments as kill switches (recommended);
   (b) keep every switch forever; (c) delete them all now except payments.
3. Where Lydia lives. (a) One "Paiements" row holding the provider, the contract terms and the coming
   credentials screen (recommended); (b) credentials in their own top-level row; (c) the provider stays
   with the other switches.
4. Confirmations. (a) A sentence saying the consequence for maintenance, the minimum version, payments,
   calls and lives, retention (recommended); (b) the same plus typing a word for the minimum version;
   (c) none, the journal is the undo.
