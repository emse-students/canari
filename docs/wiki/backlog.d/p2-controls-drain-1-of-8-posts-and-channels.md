## P2 - Controls drain 1/8: posts and channels (98 raw controls, 34 files)

target: 1.10.0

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
