## P2 - Controls drain 7/8: administration, settings, moderation (98 raw controls, 30 files)

target: 1.10.0

Part of the 1.10.0 UI-homogeneity programme ([decision](../decisions/owner-decisions-of-2026-12-08-ui-homogeneity.md)):
the owner chose to drain the raw-controls ratchet to ZERO before 1.10.0, one pull request per zone.
This zone is the admin routes, the account settings sections, the moderation queue. Every hand-drawn `<button>`, `<select>` and text `<input>` below becomes
`ui/Button`, `ui/Select` (`ui/Picker`) or `ui/Input`, following
[controls](../frontend/controls.md): 40px high, 8px corners, yellow only for the primary action of a
surface, the thin grey field edge for the secondary one, `size="compact"` (32px) only for a dense
toolbar. A pill (999px) stays for chips, filters and badges only. A control that is genuinely not a
button (a whole tappable surface) takes the `bare` variant, never a raw tag.

**The pull request lowers the ratchet**: run
`CANARI_RATCHET_WRITE=1 bun x vitest run src/lib/styles/controlsGuard.test.ts` in `frontend/` and
commit `rawControlsRatchet.json`; every file listed here must be gone from it (or the entry says why
one stays, with the component that is missing). Measured on 2026-12-08 against `origin/main`:

- `frontend/src/lib/components/moderation/ModerationChatLineBlock.svelte` - 1 (1 button, 0 select, 0 input)
- `frontend/src/lib/components/moderation/ModerationLiveBlock.svelte` - 3 (3 button, 0 select, 0 input)
- `frontend/src/lib/components/moderation/ModerationLiveCutDialog.svelte` - 1 (1 button, 0 select, 0 input)
- `frontend/src/lib/components/moderation/ModerationLiveWithdrawDialog.svelte` - 3 (3 button, 0 select, 0 input)
- `frontend/src/lib/components/moderation/ModerationMuteDialog.svelte` - 3 (3 button, 0 select, 0 input)
- `frontend/src/lib/components/moderation/ModerationPostPreviewModal.svelte` - 1 (1 button, 0 select, 0 input)
- `frontend/src/lib/components/moderation/ReportReasonDialog.svelte` - 3 (3 button, 0 select, 0 input)
- `frontend/src/lib/components/settings/MinesweeperCell.svelte` - 1 (1 button, 0 select, 0 input)
- `frontend/src/lib/components/settings/MinesweeperModal.svelte` - 9 (9 button, 0 select, 0 input)
- `frontend/src/lib/components/settings/RepostConsentSetting.svelte` - 1 (1 button, 0 select, 0 input)
- `frontend/src/lib/components/settings/SettingsAboutSection.svelte` - 2 (2 button, 0 select, 0 input)
- `frontend/src/lib/components/settings/SettingsBackupSection.svelte` - 3 (2 button, 0 select, 1 input)
- `frontend/src/lib/components/settings/SettingsBlockedSection.svelte` - 1 (1 button, 0 select, 0 input)
- `frontend/src/lib/components/settings/SettingsDangerZone.svelte` - 4 (3 button, 0 select, 1 input)
- `frontend/src/lib/components/settings/SettingsPreferencesSection.svelte` - 7 (7 button, 0 select, 0 input)
- `frontend/src/lib/components/settings/SettingsSecuritySection.svelte` - 5 (5 button, 0 select, 0 input)
- `frontend/src/lib/components/settings/SettingsStorageSection.svelte` - 1 (1 button, 0 select, 0 input)
- `frontend/src/routes/admin/agenda/+page.svelte` - 1 (1 button, 0 select, 0 input)
- `frontend/src/routes/admin/carte/+page.svelte` - 2 (1 button, 0 select, 1 input)
- `frontend/src/routes/admin/carte/[id]/+page.svelte` - 6 (5 button, 0 select, 1 input)
- `frontend/src/routes/admin/cercle/+page.svelte` - 8 (4 button, 0 select, 4 input)
- `frontend/src/routes/admin/database/+page.svelte` - 1 (1 button, 0 select, 0 input)
- `frontend/src/routes/admin/legacy-cotisations/+page.svelte` - 2 (1 button, 0 select, 1 input)
- `frontend/src/routes/admin/moderation/+page.svelte` - 7 (7 button, 0 select, 0 input)
- `frontend/src/routes/admin/platform/+page.svelte` - 5 (0 button, 0 select, 5 input)
- `frontend/src/routes/admin/profile-corrections/+page.svelte` - 5 (5 button, 0 select, 0 input)
- `frontend/src/routes/admin/spaces/+page.svelte` - 6 (5 button, 0 select, 1 input)
- `frontend/src/routes/admin/status/+page.svelte` - 2 (2 button, 0 select, 0 input)
- `frontend/src/routes/admin/storage/+page.svelte` - 1 (1 button, 0 select, 0 input)
- `frontend/src/routes/documents/+page.svelte` - 3 (2 button, 0 select, 1 input)

Done when none of these files is in `rawControlsRatchet.json`. Delete this file in that pull request.
