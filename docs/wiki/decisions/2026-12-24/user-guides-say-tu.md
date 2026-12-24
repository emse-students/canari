# The French user guides say "tu" (owner, 2026-12-24)

Charter: principle 6 (kindness: Canari speaks to a person as "tu") and principle 7 (simplicity: one voice, not one per page).

## The decision

Every French page of `docs/user-guide/` addresses the reader with "tu/te/toi/ton", like the app since the owner decision of 2026-12-17 ([ui-layout-batch](../2026-12-17/ui-layout-batch.md), rule in [durable-rules-ui-components-and-text](../../durable-rules-ui-components-and-text.md)). The trigger was a mixed set: a new page already said tu while the contribution guides said vous.

## What was done

- The pages of `docs/user-guide/` (the role guides, `prise-en-main/`, the tutorials index, `workflow-developpement.md`) were converted from "vous" to "tu": the pronouns, the possessives, the imperatives and the verb endings. Meaning, structure and each page's accent style (some pages are written without accents on purpose) are unchanged.
- `cotisations.md` (rewritten in its own pull request) and `vos-donnees-personnelles.md` (already tu) were left to those changes.
- The tutorial PDFs and screenshots are binary exports and were not touched.

## Not covered

The legal texts, the privacy policy and the store texts keep their own voice, as does the public form an outside guest fills, exactly as the 2026-12-17 rule says.
