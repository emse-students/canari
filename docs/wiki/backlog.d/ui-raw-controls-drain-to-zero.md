## P2 - UI homogeneity: drain the raw controls in seven zones, then the ratchet reaches zero

target: 1.11.1

_Consolidated by chantier (owner decision, 14 December 2026): each section below is a former entry of this area, its substance unchanged. Readings that carry the `Reading owed - ` title stay separate entries._
_Zone 1/8 (posts and channels, 98 controls, 34 files) shipped on 2026-12-15: the ratchet went from 780 to 682 controls and 249 to 215 files. `ui/Button` and `ui/Input` gained a bindable `el` handle for a caller that anchors a popover or moves focus; a hand-written action on a button becomes `{@attach fromAction(action, () => params)}`. Keep the other seven zones as below._
_Partial drain shipped on 2026-12-16 (zones 2/8 shop, 7/8 moderation and settings): ratchet 682 to 639 controls, 215 to 199 files. Done: the seven moderation components, `shop/AmountPicker`, `PartnershipCardList`, `ProductPurchaseButton`, the settings Repost/About/Backup (buttons)/Blocked/DangerZone (buttons)/Preferences/Security/Storage sections. Still raw there: the text input of `SettingsBackupSection` and `SettingsDangerZone` (a monospace field `ui/Input` does not offer yet), `MinesweeperCell` and `MinesweeperModal` (open PR). The file lists below are the 2026-12-08 measure: trust `rawControlsRatchet.json` for what remains._
_Zones 2/8, 3/8 and 4/8 (associations and shop, chat and sidebar, messages, live and notifications; 261 controls, 80 files) drained on 2026-12-17: ratchet 639 to 378 controls, 199 to 120 files. Custom-looking buttons became `<Button variant="bare">` with their classes, plain action buttons a real variant; `animate:` and `transition:` cannot sit on a component, so the element carrying them is a wrapping `div`. Zones 5/8 to 8/8 below remain.

### P2 - Controls drain 5/8: forms and pricing (100 raw controls, 19 files)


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

### P2 - Controls drain 6/8: bookings and reels (95 raw controls, 35 files)


Part of the 1.10.0 UI-homogeneity programme ([decision](../decisions/owner-decisions-of-2026-12-08-ui-homogeneity.md)):
the owner chose to drain the raw-controls ratchet to ZERO before 1.10.0, one pull request per zone.
This zone is the booking spaces and organiser tools, the reel viewer, editor and sheets. Every hand-drawn `<button>`, `<select>` and text `<input>` below becomes
`ui/Button`, `ui/Select` (`ui/Picker`) or `ui/Input`, following
[controls](../frontend/controls.md): 40px high, 8px corners, yellow only for the primary action of a
surface, the thin grey field edge for the secondary one, `size="compact"` (32px) only for a dense
toolbar. A pill (999px) stays for chips, filters and badges only. A control that is genuinely not a
button (a whole tappable surface) takes the `bare` variant, never a raw tag.

**The pull request lowers the ratchet**: run
`CANARI_RATCHET_WRITE=1 bun x vitest run src/lib/styles/controlsGuard.test.ts` in `frontend/` and
commit `rawControlsRatchet.json`; every file listed here must be gone from it (or the entry says why
one stays, with the component that is missing). Measured on 2026-12-08 against `origin/main`:

- `frontend/src/lib/components/bookings/booker/BookingSheet.svelte` - 4 (4 button, 0 select, 0 input)
- `frontend/src/lib/components/bookings/booker/ColumnSelect.svelte` - 2 (1 button, 1 select, 0 input)
- `frontend/src/lib/components/bookings/booker/DayStrip.svelte` - 4 (4 button, 0 select, 0 input)
- `frontend/src/lib/components/bookings/booker/MyBookingCard.svelte` - 2 (2 button, 0 select, 0 input)
- `frontend/src/lib/components/bookings/booker/MyBookingRow.svelte` - 1 (1 button, 0 select, 0 input)
- `frontend/src/lib/components/bookings/booker/PlanningList.svelte` - 2 (2 button, 0 select, 0 input)
- `frontend/src/lib/components/bookings/booker/SpaceBanner.svelte` - 2 (2 button, 0 select, 0 input)
- `frontend/src/lib/components/bookings/booker/SpaceGrid.svelte` - 2 (2 button, 0 select, 0 input)
- `frontend/src/lib/components/bookings/booker/SpaceList.svelte` - 1 (0 button, 0 select, 1 input)
- `frontend/src/lib/components/bookings/booker/UnitDetailSheet.svelte` - 1 (1 button, 0 select, 0 input)
- `frontend/src/lib/components/bookings/booker/WeekBar.svelte` - 3 (3 button, 0 select, 0 input)
- `frontend/src/lib/components/bookings/organiser/AvailabilityEditor.svelte` - 6 (6 button, 0 select, 0 input)
- `frontend/src/lib/components/bookings/organiser/EditBookingsTab.svelte` - 1 (1 button, 0 select, 0 input)
- `frontend/src/lib/components/bookings/organiser/ResourceEditor.svelte` - 2 (2 button, 0 select, 0 input)
- `frontend/src/lib/components/bookings/organiser/SpacePosterField.svelte` - 1 (1 button, 0 select, 0 input)
- `frontend/src/lib/components/bookings/organiser/SpaceWizard.svelte` - 4 (4 button, 0 select, 0 input)
- `frontend/src/lib/components/bookings/organiser/StrandedBookings.svelte` - 2 (2 button, 0 select, 0 input)
- `frontend/src/lib/components/bookings/organiser/TemplatePicker.svelte` - 1 (1 button, 0 select, 0 input)
- `frontend/src/lib/components/bookings/organiser/UpcomingBookings.svelte` - 4 (4 button, 0 select, 0 input)
- `frontend/src/lib/components/bookings/organiser/WeekPainter.svelte` - 2 (2 button, 0 select, 0 input)
- `frontend/src/lib/components/reels/CameraOverlayStub.test-helper.svelte` - 1 (1 button, 0 select, 0 input)
- `frontend/src/lib/components/reels/CameraScreen.svelte` - 3 (3 button, 0 select, 0 input)
- `frontend/src/lib/components/reels/PostShareSheetStub.test-helper.svelte` - 1 (1 button, 0 select, 0 input)
- `frontend/src/lib/components/reels/ReelActionRail.svelte` - 4 (4 button, 0 select, 0 input)
- `frontend/src/lib/components/reels/ReelCapture.svelte` - 3 (3 button, 0 select, 0 input)
- `frontend/src/lib/components/reels/ReelEditor.svelte` - 16 (15 button, 0 select, 1 input)
- `frontend/src/lib/components/reels/ReelPublishSheet.svelte` - 1 (1 button, 0 select, 0 input)
- `frontend/src/lib/components/reels/ReelReview.svelte` - 4 (4 button, 0 select, 0 input)
- `frontend/src/lib/components/reels/ReelSaveButton.svelte` - 2 (2 button, 0 select, 0 input)
- `frontend/src/lib/components/reels/ReelSendSheet.svelte` - 2 (2 button, 0 select, 0 input)
- `frontend/src/lib/components/reels/ReelShutter.svelte` - 1 (1 button, 0 select, 0 input)
- `frontend/src/lib/components/reels/ReelSlide.svelte` - 5 (5 button, 0 select, 0 input)
- `frontend/src/lib/components/reels/ReelViewer.svelte` - 3 (3 button, 0 select, 0 input)
- `frontend/src/lib/components/reels/ReelViewerStub.test-helper.svelte` - 1 (1 button, 0 select, 0 input)
- `frontend/src/routes/bookings/spaces/[spaceId]/manage/+page.svelte` - 1 (1 button, 0 select, 0 input)

Done when none of these files is in `rawControlsRatchet.json`. Delete this file in that pull request.

### P2 - Controls drain 7/8: administration, settings, moderation (98 raw controls, 30 files)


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

### P2 - Controls drain 8/8: shared, profile, calendar, auth and the long tail (123 raw controls, 50 files)


Part of the 1.10.0 UI-homogeneity programme ([decision](../decisions/owner-decisions-of-2026-12-08-ui-homogeneity.md)):
the owner chose to drain the raw-controls ratchet to ZERO before 1.10.0, one pull request per zone.
This zone is shared components, the profile, the agenda, sign-in, layout and navigation, and everything not listed above. Every hand-drawn `<button>`, `<select>` and text `<input>` below becomes
`ui/Button`, `ui/Select` (`ui/Picker`) or `ui/Input`, following
[controls](../frontend/controls.md): 40px high, 8px corners, yellow only for the primary action of a
surface, the thin grey field edge for the secondary one, `size="compact"` (32px) only for a dense
toolbar. A pill (999px) stays for chips, filters and badges only. A control that is genuinely not a
button (a whole tappable surface) takes the `bare` variant, never a raw tag.

**The pull request lowers the ratchet**: run
`CANARI_RATCHET_WRITE=1 bun x vitest run src/lib/styles/controlsGuard.test.ts` in `frontend/` and
commit `rawControlsRatchet.json`; every file listed here must be gone from it (or the entry says why
one stays, with the component that is missing). Measured on 2026-12-08 against `origin/main`:

- `frontend/src/lib/components/MainChatPage.svelte` - 1 (1 button, 0 select, 0 input)
- `frontend/src/lib/components/auth/BiometricBottomSheet.svelte` - 1 (1 button, 0 select, 0 input)
- `frontend/src/lib/components/auth/BiometricEnrollSheet.svelte` - 2 (2 button, 0 select, 0 input)
- `frontend/src/lib/components/auth/ChangePinModal.svelte` - 3 (0 button, 0 select, 3 input)
- `frontend/src/lib/components/auth/LoginForm.svelte` - 2 (2 button, 0 select, 0 input)
- `frontend/src/lib/components/auth/PinModal.svelte` - 11 (10 button, 0 select, 1 input)
- `frontend/src/lib/components/calendar/AddEventToCalendarButton.svelte` - 2 (2 button, 0 select, 0 input)
- `frontend/src/lib/components/calendar/CalendarDayEventsPanel.svelte` - 1 (1 button, 0 select, 0 input)
- `frontend/src/lib/components/calendar/CalendarEventDetailModal.svelte` - 2 (2 button, 0 select, 0 input)
- `frontend/src/lib/components/calendar/CalendarScheduleList.svelte` - 2 (2 button, 0 select, 0 input)
- `frontend/src/lib/components/calendar/CalendarSubscribeModal.svelte` - 3 (2 button, 0 select, 1 input)
- `frontend/src/lib/components/calendar/CoOwnerPicker.svelte` - 3 (2 button, 0 select, 1 input)
- `frontend/src/lib/components/calendar/EventFormModal.svelte` - 6 (6 button, 0 select, 0 input)
- `frontend/src/lib/components/calendar/MonthCalendarGridRich.svelte` - 1 (1 button, 0 select, 0 input)
- `frontend/src/lib/components/layout/BootGate.svelte` - 1 (1 button, 0 select, 0 input)
- `frontend/src/lib/components/layout/CallBanner.svelte` - 6 (6 button, 0 select, 0 input)
- `frontend/src/lib/components/legal/LegalDocument.svelte` - 1 (1 button, 0 select, 0 input)
- `frontend/src/lib/components/navigation/EcosystemLauncher.svelte` - 1 (1 button, 0 select, 0 input)
- `frontend/src/lib/components/navigation/MobileHeader.svelte` - 1 (1 button, 0 select, 0 input)
- `frontend/src/lib/components/navigation/Navbar.svelte` - 1 (1 button, 0 select, 0 input)
- `frontend/src/lib/components/navigation/SectionHub.svelte` - 1 (1 button, 0 select, 0 input)
- `frontend/src/lib/components/navigation/SessionActionButtons.svelte` - 1 (1 button, 0 select, 0 input)
- `frontend/src/lib/components/profile/ProfileBioSection.svelte` - 3 (3 button, 0 select, 0 input)
- `frontend/src/lib/components/profile/ProfileCorrectionRequest.svelte` - 3 (3 button, 0 select, 0 input)
- `frontend/src/lib/components/profile/ProfileEditForm.svelte` - 9 (4 button, 2 select, 3 input)
- `frontend/src/lib/components/profile/ProfileFollowersSection.svelte` - 4 (4 button, 0 select, 0 input)
- `frontend/src/lib/components/profile/ProfileRoleHistorySection.svelte` - 7 (4 button, 0 select, 3 input)
- `frontend/src/lib/components/shared/CardIconEditor.svelte` - 2 (2 button, 0 select, 0 input)
- `frontend/src/lib/components/shared/CommentsDrawer.svelte` - 2 (2 button, 0 select, 0 input)
- `frontend/src/lib/components/shared/FullScreenViewer.svelte` - 2 (2 button, 0 select, 0 input)
- `frontend/src/lib/components/shared/GlassMenuButton.svelte` - 2 (2 button, 0 select, 0 input)
- `frontend/src/lib/components/shared/MarkdownComposerToolbar.svelte` - 2 (2 button, 0 select, 0 input)
- `frontend/src/lib/components/shared/MediaLightbox.svelte` - 6 (6 button, 0 select, 0 input)
- `frontend/src/lib/components/shared/MediaLoadFailure.svelte` - 1 (1 button, 0 select, 0 input)
- `frontend/src/lib/components/shared/MentionDropdown.svelte` - 1 (1 button, 0 select, 0 input)
- `frontend/src/lib/components/shared/MlsFatalErrorBanner.svelte` - 1 (1 button, 0 select, 0 input)
- `frontend/src/lib/components/shared/MultiUserSelector.svelte` - 1 (1 button, 0 select, 0 input)
- `frontend/src/lib/components/shared/PdfViewerModal.svelte` - 3 (3 button, 0 select, 0 input)
- `frontend/src/lib/components/shared/PermissionGrid.svelte` - 1 (1 button, 0 select, 0 input)
- `frontend/src/lib/components/shared/SidePanel.svelte` - 2 (2 button, 0 select, 0 input)
- `frontend/src/lib/components/shared/UserAutocomplete.svelte` - 1 (0 button, 0 select, 1 input)
- `frontend/src/lib/components/shared/VideoPreparationProgress.svelte` - 1 (1 button, 0 select, 0 input)
- `frontend/src/routes/+error.svelte` - 2 (2 button, 0 select, 0 input)
- `frontend/src/routes/auth/callback/+page.svelte` - 1 (1 button, 0 select, 0 input)
- `frontend/src/routes/calendar/+page.svelte` - 4 (4 button, 0 select, 0 input)
- `frontend/src/routes/calendar/export/+page.svelte` - 5 (5 button, 0 select, 0 input)
- `frontend/src/routes/profile/(me)/+page.svelte` - 1 (1 button, 0 select, 0 input)
- `frontend/src/test/stubs/ComposerGoLiveStub.svelte` - 1 (1 button, 0 select, 0 input)
- `frontend/src/test/stubs/LiveCardStub.svelte` - 1 (1 button, 0 select, 0 input)
- `frontend/src/test/stubs/LiveOverlayStub.svelte` - 1 (1 button, 0 select, 0 input)

Done when none of these files is in `rawControlsRatchet.json`. Delete this file in that pull request.

### P2 - The raw-controls ratchet reaches zero and its file is deleted, the guard becoming absolute


The last step of the controls drain ([decision](../decisions/owner-decisions-of-2026-12-08-ui-homogeneity.md)): once the eight zone entries
(`p2-controls-drain-*`) have shipped, `frontend/src/lib/styles/rawControlsRatchet.json` is empty. In
that pull request delete it, and turn `controlsGuard.test.ts` into an absolute guard: no
`<button>`, `<select>` or text `<input>` outside `components/ui/`, with no list to add to. Remove
the ratchet-writing test and the "ratchet" wording from `controls.md` and `controlsGuard.test.ts`,
and do the same for every family ratchet that reached zero by then (the back pattern, the empty state,
the layout, the legal shell). Done when `git ls-files '*Ratchet.json'` lists nothing for the UI.

Owed by the later zones: `iconButtonScale.test.ts` now also scans `<Button variant="bare">`, and its
`SIZED_BY_A_NEIGHBOUR` list carries the bare Buttons of the chat, mail and settings zones (the padded
`ConversationMediaPanel` header pair and `MailRow` should take the shared icon class when their zone drains).
