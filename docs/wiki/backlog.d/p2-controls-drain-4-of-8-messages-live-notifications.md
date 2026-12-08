## P2 - Controls drain 4/8: messages, live, notifications (83 raw controls, 26 files)

target: 1.10.0

Part of the 1.10.0 UI-homogeneity programme ([decision](../decisions/owner-decisions-of-2026-12-08-ui-homogeneity.md)):
the owner chose to drain the raw-controls ratchet to ZERO before 1.10.0, one pull request per zone.
This zone is message bubbles and their menus, the live viewer and broadcaster, the notification rows. Every hand-drawn `<button>`, `<select>` and text `<input>` below becomes
`ui/Button`, `ui/Select` (`ui/Picker`) or `ui/Input`, following
[controls](../frontend/controls.md): 40px high, 8px corners, yellow only for the primary action of a
surface, the thin grey field edge for the secondary one, `size="compact"` (32px) only for a dense
toolbar. A pill (999px) stays for chips, filters and badges only. A control that is genuinely not a
button (a whole tappable surface) takes the `bare` variant, never a raw tag.

**The pull request lowers the ratchet**: run
`CANARI_RATCHET_WRITE=1 bun x vitest run src/lib/styles/controlsGuard.test.ts` in `frontend/` and
commit `rawControlsRatchet.json`; every file listed here must be gone from it (or the entry says why
one stays, with the component that is missing). Measured on 2026-12-08 against `origin/main`:

- `frontend/src/lib/components/live/LiveBroadcaster.svelte` - 8 (8 button, 0 select, 0 input)
- `frontend/src/lib/components/live/LiveChatPanel.svelte` - 7 (7 button, 0 select, 0 input)
- `frontend/src/lib/components/live/LiveFeedCard.svelte` - 1 (1 button, 0 select, 0 input)
- `frontend/src/lib/components/live/LiveReactionBar.svelte` - 1 (1 button, 0 select, 0 input)
- `frontend/src/lib/components/live/LiveReportControl.svelte` - 1 (1 button, 0 select, 0 input)
- `frontend/src/lib/components/live/LiveViewer.svelte` - 5 (5 button, 0 select, 0 input)
- `frontend/src/lib/components/messages/ChatReelTile.svelte` - 3 (3 button, 0 select, 0 input)
- `frontend/src/lib/components/messages/ControlRefusedNotice.svelte` - 1 (1 button, 0 select, 0 input)
- `frontend/src/lib/components/messages/EmojiGrid.svelte` - 6 (5 button, 0 select, 1 input)
- `frontend/src/lib/components/messages/MessageBubble.svelte` - 3 (3 button, 0 select, 0 input)
- `frontend/src/lib/components/messages/MessageBubbleToolbar.svelte` - 9 (9 button, 0 select, 0 input)
- `frontend/src/lib/components/messages/MessageEmojiPicker.svelte` - 1 (1 button, 0 select, 0 input)
- `frontend/src/lib/components/messages/MessageMediaRenderer.svelte` - 8 (8 button, 0 select, 0 input)
- `frontend/src/lib/components/messages/MessageMentionChip.svelte` - 1 (1 button, 0 select, 0 input)
- `frontend/src/lib/components/messages/MessageMetadata.svelte` - 4 (4 button, 0 select, 0 input)
- `frontend/src/lib/components/messages/MessageMobileActions.svelte` - 4 (4 button, 0 select, 0 input)
- `frontend/src/lib/components/messages/MessageReactions.svelte` - 2 (2 button, 0 select, 0 input)
- `frontend/src/lib/components/messages/MessageReplyQuote.svelte` - 1 (1 button, 0 select, 0 input)
- `frontend/src/lib/components/messages/UploadAction.svelte` - 2 (2 button, 0 select, 0 input)
- `frontend/src/lib/components/messages/VoiceMessagePlayer.svelte` - 4 (4 button, 0 select, 0 input)
- `frontend/src/lib/components/notifications/DeviceNoticeRow.svelte` - 2 (2 button, 0 select, 0 input)
- `frontend/src/lib/components/notifications/NotificationRow.svelte` - 1 (1 button, 0 select, 0 input)
- `frontend/src/routes/lives/[liveId]/+page.svelte` - 2 (2 button, 0 select, 0 input)
- `frontend/src/routes/notifications/+page.svelte` - 1 (1 button, 0 select, 0 input)
- `frontend/src/routes/notifications/follow-requests/+page.svelte` - 3 (3 button, 0 select, 0 input)
- `frontend/src/routes/notifications/requests/+page.svelte` - 2 (2 button, 0 select, 0 input)

Done when none of these files is in `rawControlsRatchet.json`. Delete this file in that pull request.
