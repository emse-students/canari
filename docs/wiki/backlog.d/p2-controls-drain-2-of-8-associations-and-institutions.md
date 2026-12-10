## P2 - Controls drain 2/8: associations, institutions, shop (92 raw controls, 33 files)

target: 1.10.0

Part of the 1.10.0 UI-homogeneity programme ([decision](../decisions/owner-decisions-of-2026-12-08-ui-homogeneity.md)):
the owner chose to drain the raw-controls ratchet to ZERO before 1.10.0, one pull request per zone.
This zone is the association pages and their edit hubs, lists, institutions, the shop, the join pages. Every hand-drawn `<button>`, `<select>` and text `<input>` below becomes
`ui/Button`, `ui/Select` (`ui/Picker`) or `ui/Input`, following
[controls](../frontend/controls.md): 40px high, 8px corners, yellow only for the primary action of a
surface, the thin grey field edge for the secondary one, `size="compact"` (32px) only for a dense
toolbar. A pill (999px) stays for chips, filters and badges only. A control that is genuinely not a
button (a whole tappable surface) takes the `bare` variant, never a raw tag.

**The pull request lowers the ratchet**: run
`CANARI_RATCHET_WRITE=1 bun x vitest run src/lib/styles/controlsGuard.test.ts` in `frontend/` and
commit `rawControlsRatchet.json`; every file listed here must be gone from it (or the entry says why
one stays, with the component that is missing). Measured on 2026-12-08 against `origin/main`:

- `frontend/src/lib/components/admin/access/ReadGrantCard.svelte` - 1 (1 button, 0 select, 0 input)
- `frontend/src/lib/components/admin/access/ReviewerCard.svelte` - 1 (1 button, 0 select, 0 input)
- `frontend/src/lib/components/associations/AssociationCalendarSection.svelte` - 5 (5 button, 0 select, 0 input)
- `frontend/src/lib/components/associations/AssociationCreatePage.svelte` - 1 (1 button, 0 select, 0 input)
- `frontend/src/lib/components/associations/AssociationDocumentManager.svelte` - 4 (4 button, 0 select, 0 input)
- `frontend/src/lib/components/associations/AssociationMemberRow.svelte` - 3 (2 button, 0 select, 1 input)
- `frontend/src/lib/components/associations/CellPicker.svelte` - 2 (2 button, 0 select, 0 input)
- `frontend/src/lib/components/associations/SquareImageCropper.svelte` - 2 (2 button, 0 select, 0 input)
- `frontend/src/lib/components/associations/edit/EditAchatsTab.svelte` - 5 (4 button, 0 select, 1 input)
- `frontend/src/lib/components/associations/edit/EditAudienceTab.svelte` - 2 (2 button, 0 select, 0 input)
- `frontend/src/lib/components/associations/edit/EditBoutiqueTab.svelte` - 13 (2 button, 0 select, 11 input)
- `frontend/src/lib/components/associations/edit/EditCotisationsTab.svelte` - 7 (2 button, 0 select, 5 input)
- `frontend/src/lib/components/associations/edit/EditDangerTab.svelte` - 2 (2 button, 0 select, 0 input)
- `frontend/src/lib/components/associations/edit/EditFormsTab.svelte` - 1 (1 button, 0 select, 0 input)
- `frontend/src/lib/components/associations/edit/EditMembersTab.svelte` - 4 (3 button, 0 select, 1 input)
- `frontend/src/lib/components/associations/edit/EditPartnershipsTab.svelte` - 4 (4 button, 0 select, 0 input)
- `frontend/src/lib/components/associations/edit/EditProfileTab.svelte` - 4 (4 button, 0 select, 0 input)
- `frontend/src/lib/components/associations/edit/EditProposalsTab.svelte` - 3 (3 button, 0 select, 0 input)
- `frontend/src/lib/components/associations/edit/LydiaCashiersSection.svelte` - 3 (0 button, 3 select, 0 input)
- `frontend/src/lib/components/associations/edit/LydiaResponsableForm.svelte` - 2 (1 button, 1 select, 0 input)
- `frontend/src/lib/components/associations/edit/PartnershipEditor.svelte` - 7 (3 button, 0 select, 4 input)
- `frontend/src/lib/components/associations/edit/RefundDialog.svelte` - 2 (0 button, 0 select, 2 input)
- `frontend/src/lib/components/associations/edit/TierRiseEditor.svelte` - 1 (0 button, 0 select, 1 input)
- `frontend/src/lib/components/shop/AmountPicker.svelte` - 3 (3 button, 0 select, 0 input)
- `frontend/src/lib/components/shop/PartnershipCardList.svelte` - 2 (2 button, 0 select, 0 input)
- `frontend/src/lib/components/shop/ProductPurchaseButton.svelte` - 1 (1 button, 0 select, 0 input)
- `frontend/src/routes/associations/+page.svelte` - 1 (1 button, 0 select, 0 input)
- `frontend/src/routes/associations/[slug]/edit/[[section]]/+page.svelte` - 1 (1 button, 0 select, 0 input)
- `frontend/src/routes/c/join/[token]/+page.svelte` - 1 (1 button, 0 select, 0 input)
- `frontend/src/routes/f/[id]/+page.svelte` - 1 (0 button, 0 select, 1 input)
- `frontend/src/routes/g/join/[token]/+page.svelte` - 1 (1 button, 0 select, 0 input)
- `frontend/src/routes/institutions/+page.svelte` - 1 (1 button, 0 select, 0 input)
- `frontend/src/routes/lists/+page.svelte` - 1 (1 button, 0 select, 0 input)

Done when none of these files is in `rawControlsRatchet.json`. Delete this file in that pull request.
