## P2 - Controls drain 8/8: shared, profile, calendar, auth and the long tail (123 raw controls, 50 files)

target: 1.10.0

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
