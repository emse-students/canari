## P2 - Controls drain 6/8: bookings and reels (95 raw controls, 35 files)

target: 1.10.0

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
