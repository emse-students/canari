## P2 - The legal pages get the app's shell (header, tab bar), not a beige gradient

target: 1.10.0

Part of the 1.10.0 UI-homogeneity programme ([decision](../decisions/owner-decisions-of-2026-12-08-ui-homogeneity.md), item 6). The legal pages
(`routes/legal/cgu`, `privacy`, `child-safety`, `miconnect`, drawn by
`components/legal/LegalDocument.svelte`) have no header, no tab bar and a beige gradient, so they look
like another site. Put them in the same shell as every other page (`PageContainer`, the
`PageHeader` with its back arrow to where they were opened from, the bottom bar and the sidebar), drop
the gradient for the tokens, and keep the section rail. A guard test asserts every
`routes/legal/*` page is rendered through the shell. Delete the `LegalDocument` back text and arrow
(it is in `backPatternRatchet.json`) in the same pull request.
