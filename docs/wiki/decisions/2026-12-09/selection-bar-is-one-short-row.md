# The selection bar is one short row

Owner, 2026-12-09. (owner, 2026-12-09, desktop and phone): "1 sélectionné"
wrapped on two lines under the row of icons. The bar is now close (x), the count on ONE line
(`whitespace-nowrap`, truncated if ever needed), then Archive and Delete as icons and "...";
"Tout sélectionner", "Marquer lu / non lu", "Déplacer" and the rest are in the "..." menu
(`MailActionBar`, `mailSelectionMenu.ts`, tested in `MailRow.svelte.test.ts`). The open thread's
bar keeps its read toggle.
