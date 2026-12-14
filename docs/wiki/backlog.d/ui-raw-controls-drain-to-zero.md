## P2 - UI homogeneity: drain the raw controls in eight zones, then the ratchet reaches zero

target: 1.10.3

_Consolidated by chantier (owner decision, 14 December 2026): each section below is a former entry of this area, its substance unchanged. Readings that carry the `Reading owed - ` title stay separate entries._

### P2 - Controls drain 1/8: posts and channels (98 raw controls, 34 files)


Part of the 1.10.0 UI-homogeneity programme ([decision](../decisions/owner-decisions-of-2026-12-08-ui-homogeneity.md)):
the owner chose to drain the raw-controls ratchet to ZERO before 1.10.0, one pull request per zone.
This zone is the feed, the post card and its composer, comments, the channel lists. Every hand-drawn `<button>`, `<select>` and text `<input>` below becomes
`ui/Button`, `ui/Select` (`ui/Picker`) or `ui/Input`, following
[controls](../frontend/controls.md): 40px high, 8px corners, yellow only for the primary action of a
surface, the thin grey field edge for the secondary one, `size="compact"` (32px) only for a dense
toolbar. A pill (999px) stays for chips, filters and badges only. A control that is genuinely not a
button (a whole tappable surface) takes the `bare` variant, never a raw tag.

**The pull request lowers the ratchet**: run
`CANARI_RATCHET_WRITE=1 bun x vitest run src/lib/styles/controlsGuard.test.ts` in `frontend/` and
commit `rawControlsRatchet.json`; every file listed here must be gone from it (or the entry says why
one stays, with the component that is missing). Measured on 2026-12-08 against `origin/main`:

- `frontend/src/lib/components/channels/ChannelPoll.svelte` - 1 (1 button, 0 select, 0 input)
- `frontend/src/lib/components/channels/PollComposerModal.svelte` - 4 (3 button, 0 select, 1 input)
- `frontend/src/lib/components/guidance/GuideOverlay.svelte` - 3 (3 button, 0 select, 0 input)
- `frontend/src/lib/components/posts/CommentComposer.svelte` - 6 (6 button, 0 select, 0 input)
- `frontend/src/lib/components/posts/CommentItem.svelte` - 9 (8 button, 0 select, 1 input)
- `frontend/src/lib/components/posts/CommentLikeButton.svelte` - 1 (1 button, 0 select, 0 input)
- `frontend/src/lib/components/posts/CommentsPreview.svelte` - 2 (2 button, 0 select, 0 input)
- `frontend/src/lib/components/posts/CreatePostForm.svelte` - 2 (2 button, 0 select, 0 input)
- `frontend/src/lib/components/posts/EditPostForm.svelte` - 2 (2 button, 0 select, 0 input)
- `frontend/src/lib/components/posts/FeedTabRow.svelte` - 1 (1 button, 0 select, 0 input)
- `frontend/src/lib/components/posts/FormSection.svelte` - 1 (1 button, 0 select, 0 input)
- `frontend/src/lib/components/posts/MediaCaptionChip.svelte` - 1 (1 button, 0 select, 0 input)
- `frontend/src/lib/components/posts/MediaCaptionField.svelte` - 1 (0 button, 0 select, 1 input)
- `frontend/src/lib/components/posts/MediaThumbRemoveButton.svelte` - 1 (1 button, 0 select, 0 input)
- `frontend/src/lib/components/posts/PollOptionsEditor.svelte` - 3 (2 button, 0 select, 1 input)
- `frontend/src/lib/components/posts/PollSection.svelte` - 1 (1 button, 0 select, 0 input)
- `frontend/src/lib/components/posts/PollVotersSheet.svelte` - 1 (1 button, 0 select, 0 input)
- `frontend/src/lib/components/posts/PostActions.svelte` - 3 (3 button, 0 select, 0 input)
- `frontend/src/lib/components/posts/PostActionsMenu.svelte` - 15 (15 button, 0 select, 0 input)
- `frontend/src/lib/components/posts/PostComments.svelte` - 2 (2 button, 0 select, 0 input)
- `frontend/src/lib/components/posts/PostComposerBar.svelte` - 7 (7 button, 0 select, 0 input)
- `frontend/src/lib/components/posts/PostContent.svelte` - 2 (2 button, 0 select, 0 input)
- `frontend/src/lib/components/posts/PostMedia.svelte` - 2 (2 button, 0 select, 0 input)
- `frontend/src/lib/components/posts/PostMediaOpenStub.test-helper.svelte` - 1 (1 button, 0 select, 0 input)
- `frontend/src/lib/components/posts/PostMentionLink.svelte` - 1 (1 button, 0 select, 0 input)
- `frontend/src/lib/components/posts/PostPolls.svelte` - 3 (3 button, 0 select, 0 input)
- `frontend/src/lib/components/posts/PostRepostersSheet.svelte` - 2 (2 button, 0 select, 0 input)
- `frontend/src/lib/components/posts/PostShareSheet.svelte` - 5 (4 button, 0 select, 1 input)
- `frontend/src/lib/components/posts/PublishQueueBanner.svelte` - 3 (3 button, 0 select, 0 input)
- `frontend/src/lib/components/posts/ReactionsDisplay.svelte` - 1 (1 button, 0 select, 0 input)
- `frontend/src/lib/components/posts/ReelsEntryButton.svelte` - 1 (1 button, 0 select, 0 input)
- `frontend/src/lib/components/posts/RepublishDialog.svelte` - 4 (3 button, 0 select, 1 input)
- `frontend/src/routes/posts/+page.svelte` - 5 (5 button, 0 select, 0 input)
- `frontend/src/routes/posts/[postId]/+page.svelte` - 1 (1 button, 0 select, 0 input)

Done when none of these files is in `rawControlsRatchet.json`. Delete this file in that pull request.

### P2 - Controls drain 2/8: associations, institutions, shop (92 raw controls, 33 files)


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

### P2 - Controls drain 3/8: chat and sidebar (98 raw controls, 24 files)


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

### P2 - Controls drain 4/8: messages, live, notifications (83 raw controls, 26 files)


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
