## P2 - Controls drain 3/8: chat and sidebar (98 raw controls, 24 files)

target: 1.10.0

Part of the 1.10.0 UI-homogeneity programme ([decision](../decisions/owner-decisions-of-2026-12-08-ui-homogeneity.md)):
the owner chose to drain the raw-controls ratchet to ZERO before 1.10.0, one pull request per zone.
This zone is the conversation screen, its composer and panels, the sidebar. Every hand-drawn `<button>`, `<select>` and text `<input>` below becomes
`ui/Button`, `ui/Select` (`ui/Picker`) or `ui/Input`, following
[controls](../frontend/controls.md): 40px high, 8px corners, yellow only for the primary action of a
surface, the thin grey field edge for the secondary one, `size="compact"` (32px) only for a dense
toolbar. A pill (999px) stays for chips, filters and badges only. A control that is genuinely not a
button (a whole tappable surface) takes the `bare` variant, never a raw tag.

**The pull request lowers the ratchet**: run
`CANARI_RATCHET_WRITE=1 bun x vitest run src/lib/styles/controlsGuard.test.ts` in `frontend/` and
commit `rawControlsRatchet.json`; every file listed here must be gone from it (or the entry says why
one stays, with the component that is missing). Measured on 2026-12-08 against `origin/main`:

- `frontend/src/lib/components/chat/CallOverlay.svelte` - 6 (6 button, 0 select, 0 input)
- `frontend/src/lib/components/chat/CallPermissionControl.svelte` - 1 (1 button, 0 select, 0 input)
- `frontend/src/lib/components/chat/ChannelSettingsPanel.svelte` - 2 (1 button, 0 select, 1 input)
- `frontend/src/lib/components/chat/ChatArea.svelte` - 14 (13 button, 0 select, 1 input)
- `frontend/src/lib/components/chat/ChatComposer.svelte` - 11 (11 button, 0 select, 0 input)
- `frontend/src/lib/components/chat/ChatGroupPanel.svelte` - 7 (5 button, 0 select, 2 input)
- `frontend/src/lib/components/chat/ChatHeader.svelte` - 9 (9 button, 0 select, 0 input)
- `frontend/src/lib/components/chat/ComposerEmojiPicker.svelte` - 1 (1 button, 0 select, 0 input)
- `frontend/src/lib/components/chat/ComposerGifPanel.svelte` - 2 (2 button, 0 select, 0 input)
- `frontend/src/lib/components/chat/ConversationMediaPanel.svelte` - 3 (3 button, 0 select, 0 input)
- `frontend/src/lib/components/chat/ConversationTile.svelte` - 1 (1 button, 0 select, 0 input)
- `frontend/src/lib/components/chat/DeviceManagementPanel.svelte` - 5 (4 button, 0 select, 1 input)
- `frontend/src/lib/components/chat/GifGrid.svelte` - 5 (4 button, 0 select, 1 input)
- `frontend/src/lib/components/chat/GifPickerModal.svelte` - 1 (1 button, 0 select, 0 input)
- `frontend/src/lib/components/chat/JoinRequestRow.svelte` - 2 (2 button, 0 select, 0 input)
- `frontend/src/lib/components/chat/NotificationLevelControl.svelte` - 1 (1 button, 0 select, 0 input)
- `frontend/src/lib/components/chat/SharedMediaThumb.svelte` - 1 (1 button, 0 select, 0 input)
- `frontend/src/lib/components/chat/VoiceRecorder.svelte` - 3 (3 button, 0 select, 0 input)
- `frontend/src/lib/components/sidebar/CommunityRailMenu.svelte` - 1 (1 button, 0 select, 0 input)
- `frontend/src/lib/components/sidebar/Sidebar.svelte` - 8 (8 button, 0 select, 0 input)
- `frontend/src/lib/components/sidebar/SidebarCommunityAdminPanel.svelte` - 5 (3 button, 0 select, 2 input)
- `frontend/src/lib/components/sidebar/SidebarHeaderControls.svelte` - 3 (3 button, 0 select, 0 input)
- `frontend/src/lib/components/sidebar/SidebarNewChannelModal.svelte` - 4 (3 button, 0 select, 1 input)
- `frontend/src/lib/components/sidebar/SidebarNewCommunityModal.svelte` - 2 (1 button, 0 select, 1 input)

Done when none of these files is in `rawControlsRatchet.json`. Delete this file in that pull request.
