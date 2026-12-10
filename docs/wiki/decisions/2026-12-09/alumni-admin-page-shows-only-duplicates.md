# The Alumni duplicates page shows only duplicates, and counts every open merge

Owner, 2026-12-09. Charter principle 2 (the essential is never lost): an item an admin owns must stay
in front of them until it closes.

**A. No "Comptes Alumni sans correspondance" section.** *"pas la peine de mettre 'Comptes Alumni sans
correspondance', c'est normal d'en avoir, ce ne sont pas des doublons"*. An Alumni-created account no
CAS account matches is no duplicate: `/admin/alumni-duplicates` does not list it
(`AlumniMergeService.listDuplicates` keeps only the accounts with an eligible candidate, so the page
lists exactly what the queue flags and counts). Removed with it: the section, its strings
(`admin_alumni_unpaired_title`, `admin_alumni_unpaired_desc`) and the split of the list. A listed
duplicate with a candidate but no name-and-promo match keeps its manual merge ("Rattacher à un autre
compte") and "Pas un doublon".

**B. Every open merge counts until it closes.** A MARKED merge dropped out of the count at the mark and
waited, unseen, for the duplicate's next Alumni sign-in (D56): two sat 1-2 weeks. The Administration
entry count and the page's row count now include every open `alumni_merges` row (no `completedAt`;
requested or marked), with NO clock or age threshold, via `alumniQueueCountSql` (social-service). A flag
and its open merge are one item. The flag's single push is unchanged and no push is added; a merge that
closes (completion, cancel) recounts the badges. Open merges were already listed on the page.
