## P2 - Controls drain 5/8: forms and pricing (100 raw controls, 19 files)

target: 1.10.0

Part of the 1.10.0 UI-homogeneity programme ([decision](../decisions/owner-decisions-of-2026-12-08-ui-homogeneity.md)):
the owner chose to drain the raw-controls ratchet to ZERO before 1.10.0, one pull request per zone.
This zone is the form builder and filler, the pricing and cotisation editors. Every hand-drawn `<button>`, `<select>` and text `<input>` below becomes
`ui/Button`, `ui/Select` (`ui/Picker`) or `ui/Input`, following
[controls](../frontend/controls.md): 40px high, 8px corners, yellow only for the primary action of a
surface, the thin grey field edge for the secondary one, `size="compact"` (32px) only for a dense
toolbar. A pill (999px) stays for chips, filters and badges only. A control that is genuinely not a
button (a whole tappable surface) takes the `bare` variant, never a raw tag.

**The pull request lowers the ratchet**: run
`CANARI_RATCHET_WRITE=1 bun x vitest run src/lib/styles/controlsGuard.test.ts` in `frontend/` and
commit `rawControlsRatchet.json`; every file listed here must be gone from it (or the entry says why
one stays, with the component that is missing). Measured on 2026-12-08 against `origin/main`:

- `frontend/src/lib/components/forms/AddQuestionWizard.svelte` - 5 (4 button, 0 select, 1 input)
- `frontend/src/lib/components/forms/ChoiceOptionsEditor.svelte` - 5 (3 button, 0 select, 2 input)
- `frontend/src/lib/components/forms/FormBuilder.svelte` - 13 (12 button, 0 select, 1 input)
- `frontend/src/lib/components/forms/FormPaymentSection.svelte` - 3 (2 button, 0 select, 1 input)
- `frontend/src/lib/components/forms/FormQuestion.svelte` - 3 (2 button, 0 select, 1 input)
- `frontend/src/lib/components/forms/FormQuestionsSection.svelte` - 1 (1 button, 0 select, 0 input)
- `frontend/src/lib/components/forms/FormResponsesPanel.svelte` - 4 (3 button, 0 select, 1 input)
- `frontend/src/lib/components/forms/FormSection.svelte` - 1 (1 button, 0 select, 0 input)
- `frontend/src/lib/components/forms/FormSubmissionsTable.svelte` - 3 (3 button, 0 select, 0 input)
- `frontend/src/lib/components/forms/GridAxesTable.svelte` - 15 (14 button, 0 select, 1 input)
- `frontend/src/lib/components/forms/ProductGridEditor.svelte` - 10 (7 button, 0 select, 3 input)
- `frontend/src/lib/components/forms/ProductGridOrderBar.svelte` - 1 (1 button, 0 select, 0 input)
- `frontend/src/lib/components/forms/ProductGridQuestion.svelte` - 6 (6 button, 0 select, 0 input)
- `frontend/src/lib/components/pricing/CriterionEditor.svelte` - 8 (6 button, 0 select, 2 input)
- `frontend/src/lib/components/pricing/PriceCellsEditor.svelte` - 11 (8 button, 0 select, 3 input)
- `frontend/src/lib/components/pricing/PriceGridEditor.svelte` - 2 (2 button, 0 select, 0 input)
- `frontend/src/lib/components/pricing/PromoPicker.svelte` - 3 (2 button, 0 select, 1 input)
- `frontend/src/routes/forms/[id]/+page.svelte` - 5 (5 button, 0 select, 0 input)
- `frontend/src/routes/forms/[id]/edit/+page.svelte` - 1 (1 button, 0 select, 0 input)

Done when none of these files is in `rawControlsRatchet.json`. Delete this file in that pull request.
