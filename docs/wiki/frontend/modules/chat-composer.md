# Chat composer: drafts, replies, edits, mentions, emoji, previews and photo preparation

What this is: the composer and the things around it (drafts, reply, edit, mentions, emoji, quotes, photo
preparation). Where the code is: `ChatComposer.svelte` and `useMessaging.svelte.ts`, listed below.

Purpose: how the message composer and what it feeds behave today: the text each conversation keeps, the reply
and the edit above the field, the @mention picker, the emoji picker, how a media message is previewed and
quoted, and how a chat photo is prepared before sending. It is not the send pipeline
([chat-outbox-sending](chat-outbox-sending.md)), the attachment menu and GIF panel ([chat-gif](chat-gif.md)) or
the wire shape of edits and deletes ([chat-envelope-and-events](chat-envelope-and-events.md)).

## Where it lives

Paths are under `frontend/src/lib/` unless stated.

| What | Where |
| --- | --- |
| Composer UI, edit banner, emoji, HD switch | `components/chat/ChatComposer.svelte`, hosted by `ChatArea.svelte` |
| Drafts, armed replies, HD switch, re-encode queue | `composables/useMessaging.svelte.ts` |
| Edit state machine | `utils/chat/editSession.svelte.ts` |
| Mentions | `components/shared/MentionComposerInput.svelte`, `composables/useMentionAutocomplete.svelte.ts`, `utils/users/mentionRoster.ts` |
| Emoji | `components/chat/ComposerEmojiPicker.svelte`, `components/messages/emojiPickerShared.ts`, `EmojiGrid.svelte` |
| Preview and quote text | `envelope.ts` (`mediaKindLabel`, `previewForMedia`), `utils/chat/messaging.ts` (`quoteReference`) |
| Quote drawing, captioned bubble | `components/messages/MessageReplyQuote.svelte`, `ReplyMediaThumb.svelte`, `MessageBubble.svelte`, `MessageMediaRenderer.svelte`, `MessageInlineText.svelte`, `utils/chat/quotedMedia.ts`; deleted parent: [reply-quote-deleted-parent](../reply-quote-deleted-parent.md) |
| Salon edit | `utils/chat/channelEdit.ts`, `utils/chat/channelCrypto.ts` |
| Photo preparation | `media.ts`, `utils/imageFormat.ts`, `utils/gifClean.ts`, `utils/animatedImageClean.ts` |
| Native banner wording | `frontend/src-tauri/src/mobile/push_text.rs` |

## How it works today

### Per-conversation state

Everything the composer holds is keyed by conversation key (`convs.selectedContact`, passed down as `draftKey`):
typed text (`draftFor` / `setDraft`; an empty text leaves no entry), the armed reply (`handleReply(key, message)`,
`replyFor`, `cancelReply`; decisions log `[REPLY]`), staged files and the photo HD switch. `MainChatPage`'s
`messageText` is a `$derived` of the open conversation's draft. Drafts are memory only. `forgetAccount` clears
them at sign-out; `forgetDraftsOfLeft` (an effect in `ChatBackgroundService`) drops the draft of a conversation
that leaves the list.

A text that comes back later (a refused send via `restoreFailedDraft`, a taken-back send, a resumed salon text,
an edit's saved draft) is written through `lateDraftWriter`: created BEFORE the await or callback it outlives,
it captures `signOutGeneration()` and drops the text (logged without content) once a sign-out began.
`MainChatPage.restoreText` is the one entrance for these restores. A salon text resumed after the member left
goes to the persisted ledger (`recordUnsentSalonText`), not to the draft map.

### Edit session

Editing happens in the composer, not in the bubble. `MessageBubble` takes `onBeginEdit(messageId, text,
captionOnly)`; `canEdit` means not deleted, own, not a poll, not a voice note, handler present. `ChatComposer`
takes `editingText`, `editingAllowsEmpty`, `onCancelEdit`, `onConfirmEdit`. While an edit is open:

- a banner names the message; Send becomes a Save check, disabled until the text is non-empty (a caption may be
  emptied) and different from the original;
- Escape or the banner's X cancels; "+", paperclip, poll, GIF and microphone are hidden (`actionsHidden`);
- entering an edit focuses the field with the caret at the end, after a `tick()`;
- `submit()` is the one path for Enter and the button, and an edit does NOT clear the field: the session hands
  the draft back and a later clear would wipe it.

`createEditSession` keeps the state:

- `begin` loads the text and keeps the draft it replaced (a second `begin` keeps the FIRST).
- `cancel` and `confirm` give the draft back; `confirm` saves only a changed text.
- `reset` gives it back through the writer bound at `begin`, to the conversation the edit began in. `ChatArea`
  calls it when the conversation ID changes (read through a `$derived`, since the parent replaces the object on
  every arrival) and in `onDestroy`.
- A text restored while an edit is open joins the edit's SAVED draft (`holdRestoredText`, found by draft key),
  so cancel returns it and confirm never saves it into the edited message.
- `MentionComposerInput`'s clear after a send empties the DOM only: the parent's text is the field's only writer.

| Message | An edit changes | Wire |
| --- | --- | --- |
| text, DM or group | the text | `edit_message { messageId, newContent, editedAt }` |
| photo, video, file, CanaReel | the caption only; media and quote kept | the same frame, `newContent` is the caption |
| voice note, poll | not editable | none |
| salon, text or caption | same | a silent channel row, below |

Edit rules shared by all appliers:

- `editFitsBody(content, text)` (`envelope.ts`) is asked before `applyEditToBody`: any text, an empty one included,
  fits a media caption; only a non-empty text fits anything else. An emptied caption is stored as no caption.
- Order between edits is `editSupersedes` (later `editedAt` wins).
- An edit of a file still queued names the message, so `dependsOnAny` holds it behind the file.
- At rest the stored row decides (`sentRowContent` in `persistSent`'s compare-and-set), and `updateMessageContent`
  keeps the edited caption over the real attachment reference, so the tap-time caption never overwrites the edit.
- A salon echo still uploading is not editable (`awaitingServerId`).

**Salon edit.** A SILENT ENCRYPTED CHANNEL ROW like a reaction (`EditMsg`, `AppMessage.edit`), sealed by
`sendChannelEdit` ([channel-encryption](../../protocols/channel-encryption.md)); the server cannot validate it.
Every reader applies it through `applyChannelEdit`: the row's sender must equal the target's author, a refusal
logs `REFUSED`, and the target must be text or a caption, never a poll, notice or tombstone. The history load
applies edit rows after the page is built. An older client keeps the original text.

### Replies and quotes

A reply is armed per conversation and consumed only by a send in that conversation. The stored quote is a
`ReplyRef` built once by `quoteReference` (id, sender, a preview cut by `cutReplyPreview`); a GIF quote keeps its
whole address, a media quote is `previewForMedia(ref, caption)`.

A reply rides the FIRST file of a send, like the caption (further files are plain attachments); a voice note
and a salon attachment (`startSalonAttachment({ replyTo })`) take the same path.

1. The reference goes to the outbox entry's `replyTo`, the placeholder envelope and the row.
2. The exclusion-window rule of a text reply covers a media entry carrying a quote (`decideQuote`, before the
   seal barrier).
3. The queue read leaves a media row's payload undecoded, so `dependsOnAny` cannot see the quote: `flushOne`
   takes the lane's `heldBack` set and, once the full row is loaded, answers `uploading` (held, not failed) for
   a file whose quoted message is unsent.
4. The upload task keeps the quote read from the full row (`UploadTask.replyTo`) and returns it with the settled
   payload.
5. Once the upload names the blob, the quote goes to `MediaMsg.reply_to` (proto field 17) and the stored envelope
   (`buildMediaMessage(..., replyTo)`).

A refused, re-staged first file re-arms the reply. The native notification scanner does not read field 17.

A stored row has no `replyTo` field: the quote lives in the envelope of `content`, rebuilt by
`appMsgToEnvelope`, and `quotedIdOf` reads the envelope as well as `msg.replyTo`.

Drawing: a message that answers another keeps the render it would have without the reply.

- A captionless attachment of any kind, a link, a GIF, a lone emoji and a poll stay naked.
- A captioned photo keeps its bleeding layout, the corner facing the quote flattened by `stackedQuotePosition`.
- Only a plain text reply keeps its bubble.

A quoted photo is drawn: `ChatMessageGroups` looks the original up in the messages it already renders
(`quotedVisualMedia`, never a fetch) and `ReplyMediaThumb` (60% opacity, `aria-label` the kind label) uses, in
order:

1. the decrypted blob in memory (`retainWarmDecryptedMediaBlobUrl`, released on teardown; a video takes no hold);
2. else the sender's ThumbHash;
3. else the text label (2 and 3 log at debug only).

A quote mounted before its original downloaded takes the blob when it lands (`onDecryptedMediaHeld`, a one-shot
listener on `BlobUrlPool`, no polling).

### Media previews: one table of words

The conversation list, reply strip, stored quote, search, in-app notification and native banners say the same
words. TS: Paraglide `chat_preview_*` keys, classified by `mediaKindLabel(ref)` and composed by
`previewForMedia(ref, caption)`. Native: `PushText::render`.

| Message | Key |
| --- | --- |
| image / image of mime `image/gif` (any case) | `chat_preview_photo` / `chat_preview_gif_media` |
| video / video with `intent: reel-message` | `chat_preview_video` / `chat_preview_reel` |
| audio declared a voice note / undeclared | `chat_preview_voice_note` / `chat_preview_audio` |
| file named / nameless | `chat_preview_file` / `chat_preview_attachment` |
| a pasted GIF link (text) | `chat_preview_gif` |

- A caption FOLLOWS the kind everywhere (`chat_preview_captioned`); a file drops its name when a caption follows.
- A file name is sender-chosen text: control, bidi and format characters are stripped (`stripInvisible` in TS,
`clean_file_name` in Rust), whitespace collapsed first, capped at 60 code points.
- Cosmetic edge: Rust strips per character, TS per grapheme, so joiners survive in the app and not in a banner.
- A media envelope holds ONE file,
so there is no "N photos" line; a stack member previews as its own message ([media-batch-stack](media-batch-stack.md)).

### A media bubble with text

A photo or video with a caption and no quoted reply fills the TOP of its bubble edge to edge, caption below.

- `bleedsMedia` in `MessageBubble`: the bubble gets `overflow-hidden` (clips the corners); `MessageMediaRenderer`
  cancels the padding with `-mx-3 -mt-2`.
- The width is fixed, `w-68` (17rem), the caption sized to match.
- A video draws `object-contain` in a box of the clip's real ratio (`mediaAspectStyle`).
- Caption and body share `MessageInlineText.svelte` (mention chip, hashtag or text).
- The search highlight is body-only (`searchTerm` is not passed to `MessageMediaRenderer`).

### Mentions

`MentionComposerInput` hosts `useMentionAutocomplete` for the chat composer, post comments and the markdown field.

- **Query.** `findMentionQuery`: letters, digits, `_`, apostrophes, hyphens and spaces after the last `@`, never a
  space right after it, never across a newline, at most `MENTION_QUERY_MAX` (64). Each query word must start a
  DIFFERENT word of the name, any order, accents and case ignored (`wordsMatchQuery`). A space that leaves nobody,
  Escape or a newline ends the mention (`ended`) until the reader edits back to something the ended query no
  longer starts.
- **Roster first.** A group or salon passes its members as `mentionRoster` (`buildMentionRoster`). `suggestFromRoster`
  filters locally: a bare `@` opens the list, latest speakers first then alphabetical, at most `MENTION_MAX_ROWS`
  (6), no request. Names come from the display-name cache (the first open batch-resolves missing ones and reads the
  reader's blocks once); `MentionNameIndex` folds each name once. An empty or loading roster falls back to the
  server directory search (logged); posts and comments pass no roster.
- **Server search.** No timer: one request in flight, one queued (replacing any waiting one). Every mention change
  and `dispose` bump `generation`; a stale answer is dropped and the earlier query's rows are hidden meanwhile. A
  several-word answer is held to the same whole-query rule (`matchingWholeQuery`). A failed search warns once per
  outage. Once roster members are present the directory answer is discarded.
- **Never yourself, never someone you blocked**: decided in the composable, from `currentUserId()`.
- **Keys.** Enter or Tab completes the highlighted row, else the first; Shift+Tab, a modified Tab, Tab during IME
  and Tab with the list closed stay the browser's. The picker closes when the composer's conversation changes
  (`mentionScope` -> `dismiss()`).

### Emoji picker

`ComposerEmojiPicker.svelte` sits at the right end of the field before Send, never behind `controlsCollapsed`,
desktop only (`!isMobileViewport`).

- It reuses `bindFixedPopover` (portalled, anchored to the button) and shares `emojiPickerShared.ts` with the
  reaction picker: i18n objects, the FR/EN dataset resolver and one localStorage recent list.
- `ChatComposer.insertEmoji` splices the emoji at the caret followed by a space, closes the panel and refocuses;
  Shift (`EmojiGrid` passes `event.shiftKey`) keeps it open and adds no space.
- It is rendered INSIDE the element `clickOutside` is bound to: `containsThroughPortals` judges a portalled node by
  its ORIGIN parent, so a distant sibling would read every click on the panel as outside.

### Chat photo preparation

`IMAGE_COMPRESS_PRESETS.chat` is 1600 px at quality 0.85, `chatHd` 2560 px at 0.92; `chatPhotoPreset(hd)` picks.
`prepareMediaFiles` encodes at the PICK, keeping the picked bytes in `PendingMediaFile.source`. The HD switch:

- (`photoHdFor` / `setPhotoHd`) is per conversation, off by default, set only with something staged, deleted when
  the staging empties; it re-encodes staged photos FROM `source`, so the tile shows the bytes that will go out.
- It is not offered when only GIFs, animated WebP or APNG are staged (only a re-encoded picture keeps `source`:
  `CompressedImage.reencoded`).
- The UI is a `role="switch"` pill (`photo-hd-toggle`) at the head of the attachment panel
  (`chat_photo_hd_label`, `chat_photo_hd_hint`).
- Re-encodes of one conversation run one at a time (`photoSyncByConversation`); each pass reads the switch when
  it RUNS and encodes only entries whose `hd` marker differs, so the last requested state wins.

`compressImage` (also posts, comments, question images) re-encodes every decodable picture through the canvas,
an allowlist: pixels only, orientation applied by the decode, no EXIF, XMP, GPS, manifests or appended trailers.

- WebP at the preset quality first; unless that WebP is real and at most 85% of the original
  (`MIN_SIZE_SAVINGS_RATIO`) a JPEG is also encoded; the SMALLEST candidate is sent, never the original. A candidate
  is WebP only if its blob type says so (WebKit answers PNG). JPEG is never tried for a picture that may have
  transparency.
- A PNG is encoded as WebP at quality 1 and as PNG; without WebP (iOS) a screenshot stays PNG unless more than
  `PNG_VS_JPEG_RATIO` times larger than its JPEG. `scanPng` walks at most `MAX_PNG_CHUNKS_BEFORE_IDAT` (256)
  chunks (a flood is refused) and finds transparency and APNG's `acTL`. AVIF and unknown formats declare none, so
  the decoded canvas is scanned for a non-opaque pixel.
- The BYTES decide, never the label (`sniffImageFormat`); callers gate on `looksLikeImage`, not `file.type`. A
  file the sniff does not call a picture (a PDF, an MP4 whose `ftyp` is no image brand) is returned as it is; an
  SVG is kept.
- A GIF is cleaned, not re-encoded (`cleanGif`: header, palette, Graphic Control, `NETSCAPE2.0`, image blocks);
  animated WebP and APNG likewise (`cleanWebp`, `cleanApng`, an allowlist per format). Any irregularity refuses
  the file.
- What this engine cannot decode or encode (HEIC on Android, AVIF on an old engine, TIFF, BMP, corrupt, no canvas)
  throws the typed `ImageNotCleanableError`; the notice is `image_not_cleanable`, shown by the chat pick (the
  file is not staged), the comment composer, the question-image editor and the publish failure. The refusal logs
  at warn (`[media] picture refused ... format=... reason=...`). HEIC on iOS decodes in the WebView.

## Rules in force

- **Never force `copy` on a drop whose source is move-only**: `dropEffectFor` (`utils/composerDropZone.ts`) follows the source's `effectAllowed`, because forcing `copy` on a move-only web image makes the browser refuse the drop.
- **Never fetch a dropped web image with credentials or through the HTTP plugin**: `fetchWebImageFile` (`utils/composerTransfer.ts`) uses `webViewFetch` (`utils/fetchRouting.ts`) on every platform, because the Tauri `window.fetch` replacement sends third-party hosts through the HTTP plugin, and only origins the enforced `connect-src` allows are fetched at all (`composerDrop.ts` refuses the rest).
- **Never share composer state across conversations**: text, reply, staged files and HD flag are keyed by
  conversation, because a draft or share left in one was posted into the next
  (`useMessaging.draft.svelte.test.ts`, `useMessaging.replyScope.svelte.test.ts`).
- **Never write late text after a sign-out** (`lateDraftWriter`), because the next account opening the same DM
  would see and send it.
- **Never let an edit's text stay as a draft**: reset on conversation id change AND on unmount, because the page
  remounts on any route change and Send would post the edited text again (`ChatArea.editUnmount.svelte.test.ts`).
- **Key the edit reset on the conversation id, never the object**, because the object is replaced on every
  arrival and the banner would vanish (`ChatComposer.edit.svelte.test.ts`).
- **The parent's text is the field's only writer**, because a local override swallows the next loaded text
  (`MentionComposerInput.clearThenSet.svelte.test.ts`).
- **A media edit adds no wire shape**, because every applier already replaces only the caption and keeps `media`
  and `replyTo` (`envelope.editBody.test.ts`, `systemMessageHandler.captionEdit.test.ts`,
  `messagingEditCaption.test.ts`, `channelEdit.test.ts`, `outbox.captionEditedWhileQueued.test.ts`).
- **A moderator may remove a message, never rewrite it**: `applyChannelEdit` requires sender == target author.
- **A reply rides the first file and survives a restart**, because a stored row has no `replyTo` of its own
  (`useMessaging.replyWithAttachment.svelte.test.ts`, `outbox.replyingFile.test.ts`).
- **A file whose quoted message is unsent is held, not failed**, because only the full row names the quote.
- **A quoted thumbnail is looked up, never fetched**, because a quote must not cost a download
  (`MessageReplyQuote.mediaThumb.svelte.test.ts`).
- **The preview words exist in two copies guarded against each other**: `push_text.rs` reads the Paraglide JSON at
  test time, because banner and list must agree (`media_lines_match_the_apps_paraglide_messages`,
  `envelope.mediaPreview.test.ts`).
- **Caption and body render through `MessageInlineText`**, because spelling mention handling twice let one path
  lack it (`MessageMediaRenderer.caption.svelte.test.ts`).
- **A captioned media bubble has a fixed width**, never a percentage, because the `w-fit` bubble gives it nothing
  to resolve against (`MessageMediaRenderer.image.svelte.test.ts`).
- **The reader's own exclusion lives in the mention composable**, because a self-mention reaches no consumer and a
  new surface would forget a prop; an empty `allowedUserIds` means "no restriction" there, so it is passed only
  when non-empty (`useMentionAutocomplete.svelte.test.ts`).
- **Mention search is bounded by structure, never a clock**, because a timer applies out-of-order answers
  (`mentionRoster.search.test.ts`, `MentionComposerInput.keystrokes.svelte.test.ts`: a roster effect once looped
  on `suggestions` at the first `@`).
- **Never send the picked original of a photo, never decide by `file.type`**, because a metadata denylist can
  never be complete and EXIF carries location.
- **The HD switch is serial**, because the last requested state must win whatever order encodes finish in.

## How to verify

- `cd frontend && bunx vitest run` on the tests named above, plus `media.*.test.ts`.
- `cd frontend/src-tauri && cargo test media_lines_match` for the wording guard.
- Log tags: `[REPLY]`, `[DRAFT]`, `[MEDIA] setPhotoHd` / `photo sync`, `[OUTBOX] ... waits: the file quotes`,
  `[media] picture refused`, `[media] compressImage` (debug: format, candidates, chosen size).
- A draft that "vanishes" from a DM: drafts follow `convs.selectedContact` (the DM's map key) while the edit reset
  follows `conversation.id`; a key changing under an open conversation strands the draft until sign-out.

## See also

[chat](chat.md), [chat-gif](chat-gif.md), [chat-outbox-sending](chat-outbox-sending.md),
[chat-envelope-and-events](chat-envelope-and-events.md), [chat-search](chat-search.md),
[media-batch-stack](media-batch-stack.md), [channel-encryption](../../protocols/channel-encryption.md).
