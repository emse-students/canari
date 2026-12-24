# Association homonyms: overlapping reaches are allowed, only indistinguishable entities are refused (owner, 2026-12-24)

Detail and mechanism: [association-homonyms](../../association-homonyms.md).

1. **First answer, verbatim** (about two associations of one name): *"Le campus est bien, mais il faudrait mettre la formation si le campus ne suffit pas pour departager. Et interdire deux assos actives du meme nom, de la meme formation, du meme campus. Et pour les listes, l'annee peut servir de discrimination aussi quand c'est necessaire, mais uniquement les listes sans icones. Mettre le BDE parent pose le meme probleme si les deux s'appellent BDE."* Taken: the label is the campus, then the formation, then the year for a list without a logo; never the parent BDE.
2. **Refinement, verbatim**: *"Le BDE ICM doit pouvoir atteindre tout Saint-Etienne et quand meme etre differencie du BDE FISA. D'ou le fait d'afficher, en petit peut-etre, des choses ? Le logo sert a faire la difference sinon."* Taken: overlapping reaches are NOT refused. Two active entities are refused only when indistinguishable: same normalised name, same reach signature, and for lists the same promo year.
3. **Sections, verbatim**: *"On pourrait avoir des sections pour ne pas confondre aussi"*. Taken: pickers head their rows by campus when they span several; an entity reaching several campuses sits once under "Plusieurs campus".
4. **Renames after the PR is live**: `BDA - ISMIN` to `BDA - Bureau des Arts`, `BDS - ISMIN` to `BDS - Bureau des Sports`, `BDE - ISMIN` and `BDE FISA - Bureau des Eleves` to `BDE - Bureau des Eleves`, `Gala - ISMIN` to `Gala`. `Solidar'Ismin` stays. Not done by this change (a data repair, the lead's).

5. **`reach` on the member reads is deliberately narrow** (lead, under the owner's delegation, reversible): only each rule's `formation` and `campus`, readable by anyone who can already see the entity, because the label needs nothing else.

Charter ([principes](../../../principes.md)): principle 6, kindness, and 7, simplicity: a name is never a puzzle, and the rule is one sentence.

Readings taken by the author of the change: the rule and its renames against a real PostgreSQL (integration spec); the label util and the tile in unit and component tests. Not read on a phone.
