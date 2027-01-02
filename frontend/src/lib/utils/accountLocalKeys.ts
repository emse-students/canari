/**
 * EVERY `localStorage` KEY THAT BELONGS TO ONE ACCOUNT, IN ONE PLACE.
 *
 * The modules that read and write these keys build them HERE rather than inline, so the list an
 * account deletion sweeps ({@link accountLocalStorageKeysIn}) cannot drift from what the app writes:
 * a new per-account key that is not added to {@link ACCOUNT_KEY} is a key a deletion leaves behind,
 * and the place to add it is the one the writer already imports.
 *
 * THE ID IS PART OF THE KEY, SO IT MUST NOT BE ABLE TO REACH ANOTHER ACCOUNT'S. The user id is the
 * MiConnect `sub` (a `varchar(255)` the server copies as it comes), and the prefix-shaped keys below
 * end in `:<id>:` - an id holding `:` would make account `a`'s prefix match account `a:b`'s keys. A
 * deletion therefore runs only for an id that {@link isWipeableAccountId} accepts: the SAME allowlist
 * the native `delete_user_database` command applies, `[A-Za-z0-9_.@-]`, which covers a UUID, a hashed
 * `sub`, a username and an email address. Anything else is REFUSED loudly, never sanitised: a
 * normalised id would name a different account than the one the app wrote under.
 */

/**
 * The per-account key builders. The second argument of a two-part key is a group or a device.
 *
 * EVERY WRITER, READER AND SWEEPER OF A PER-ACCOUNT KEY BUILDS IT HERE - a module keeping its own
 * `const PREFIX = '...'` is how a key escapes the deletion's sweep. `accountLocalKeys.guard.test.ts`
 * scans the source for both shapes (one of these key literals outside this file, and a storage key
 * built inline) and fails on either.
 */
export const ACCOUNT_KEY = {
  /** `sendRatchetLedger.ts`: what this device's send ratchets have spent. */
  sendRatchetLedger: (userId: string) => `mls_send_ledger_${userId}`,
  /**
   * `BaseMlsService.resolveDeviceId`: this install's device id for the account. Called with `''` it
   * is the prefix `wasmPrefetch.ts` and `deviceReset.ts` enumerate.
   */
  deviceId: (userId: string) => `mls_device_id_${userId}`,
  /**
   * `BaseMlsService.resolveDeviceId`: the device id this install MINTED and whose first MLS state
   * no checkpoint has yet written - an enrolment in flight. A reload that finds the id beside it
   * completes the enrolment under the same id instead of reading the missing state as a loss (and
   * rotating the identity). Cleared by the first checkpoint that lands. Not a secret.
   */
  enrolmentPending: (userId: string) => `mls_enrolment_pending_${userId}`,
  /**
   * `identityRotationFailures.ts`: the identity rotations that failed in a row for this account on
   * this install - the durable count that ends the PIN-gate loop. A small integer, not a secret.
   */
  rotationFailures: (userId: string) => `mls_rotation_failures_${userId}`,
  /**
   * `visitorSession.ts`: the account's session on this browser is a PASSING-COMPUTER one, written from
   * the server's sign-in answer (docs/wiki/visitor-sign-in.md). One key per account.
   */
  visitorAccount: (userId: string) => `canari.visitor.account.${userId}`,
  /** `visitorSession.ts`: an ordinary sign-in took the account's passing device over, until bound. */
  visitorTakeover: (userId: string) => `canari.visitor.takeover.${userId}`,
  /**
   * `pinFirstSetup.ts`: the server has ACCEPTED or REGISTERED this account's PIN on this device - the
   * one local fact that may draw the gate as "returning" without asking `pin-status`.
   */
  /**
   * `seenUpTo.ts`: the device's offline copy of the account's feed "seen up to" date (epoch ms), the
   * server holding the truth - one instant, no post ids.
   */
  feedSeenUpTo: (userId: string) => `posts_last_seen_ts:${userId}`,
  /**
   * `minesweeper/owedDeclares.ts`: the declarations the server has not answered yet, sent again at the
   * next natural moment - the account's own facts, never another's after a re-login. Found missing from
   * this list by the tightened rule 4 of the guard (2026-12-27).
   */
  minesweeperOwedDeclares: (userId: string) => `canari.minesweeper.owed-declares.${userId}`,
  pinProven: (userId: string) => `canari_pin_proven:v1:${userId}`,
  /**
   * `pinSaltSealedUnder.ts`: the fingerprint of the account PIN salt this device's local state was
   * last opened under - not a secret (the server serves the salt), the fact that tells a PIN reset
   * elsewhere from a PIN changed elsewhere.
   */
  pinSaltSealedUnder: (userId: string) => `canari_pin_salt_sealed_under:v1:${userId}`,
  /**
   * `BaseMlsService.retireAbandonedDevices`: this install's OWN previous device ids, abandoned by a
   * rotation and not yet confirmed deleted on the server - a JSON array, emptied as each delete lands.
   */
  retiringDeviceIds: (userId: string) => `mls_retiring_device_ids_${userId}`,
  /**
   * `owedInvitations.ts`: the member invitations whose kept commit did not land, owed a re-plan -
   * group ids, epochs and the invited user ids, emptied as each re-plan concludes.
   */
  owedInvitations: (userId: string) => `mls_owed_invitations:v1:${userId}`,
  /**
   * `selfArriving.ts`: the "Mes notes" group this device already asked the server about and was told
   * another device holds - so a silent caller answers locally until a Welcome lands or an explicit open asks again.
   */
  selfArriving: (userId: string) => `canari_self_arriving:v1:${userId}`,
  /**
   * `owedRemovalNotices.ts`: the groups whose "you were removed" line is owed - the removal recorded,
   * its instant not answered yet (a route this server does not serve, or no answer) - a JSON array.
   */
  owedRemovalNotices: (userId: string) => `chat_owed_removal_notices:v1:${userId}`,
  /**
   * `addLockMarkers.ts`: the add locks this device took and has not had a release ANSWERED for - per
   * group, the token of the acquisition, cleared when its release is answered.
   */
  addLockMarkers: (userId: string) => `mls_add_lock_markers:v1:${userId}`,
  /** `calendar/agendaSpaceFilter.ts`: the space the account last narrowed its agenda view to. */
  agendaSpaceFilter: (userId: string) => `canari_agenda_space_filter:v1:${userId}`,
  /**
   * `timetable/timetableStore.svelte.ts`: what this device last read of the account's personal
   * timetable (the switch, the link names and the lessons of the last window), so the section opens
   * at once and offline. A local copy of the person's own data, never sent anywhere.
   */
  timetableSnapshot: (userId: string) => `canari_timetable_snapshot:v1:${userId}`,
  /**
   * `navigation/menuFacts.svelte.ts`: what the Menu last knew of the account - the organisations it
   * manages, the CanaQuiz switch and the referent seat - so the page draws complete on its first
   * frame instead of inserting those rows when their requests answer.
   */
  menuSnapshot: (userId: string) => `canari_menu_snapshot:v1:${userId}`,
  /**
   * `calendar/agendaAssociationFilter.ts`: the associations the account hid from its agenda view - a
   * JSON array of association ids (what is hidden, so a new association shows by default).
   */
  agendaAssociationFilter: (userId: string) => `canari_agenda_assoc_filter:v1:${userId}`,
  /** `directory/viewPreference.ts`: the directory view (list or grid) the account last chose. */
  directoryView: (userId: string) => `canari_directory_view:v1:${userId}`,
  /**
   * `search/recentSearches.ts`: the words the account last searched on this device - a JSON array,
   * newest first. Never sent anywhere (charter principle 1).
   */
  recentSearches: (userId: string) => `canari_recent_searches:v1:${userId}`,
  /** `postComposerDraft.ts`: the account's unsent post (its text and choices, never its media). */
  postComposerDraft: (userId: string) => `canari_post_composer_draft:${userId}`,
  /** `postCommentDraft.ts`: the account's unsent comment on one post. */
  postCommentDraft: (userId: string, postId: string) =>
    `canari_post_comment_draft:${userId}:${postId}`,
  /**
   * `localDraft.ts`: what the account was typing on one screen (`<kind>:<scope>`) and no server holds
   * yet - one key per screen and target. Called with `''` it is the prefix every sign-out erases.
   */
  localDraft: (userId: string, slot: string) => `canari_local_draft:v1:${userId}:${slot}`,
  /**
   * `sealedDraftStore.ts`: what the account is typing that is personal text, SEALED under the device
   * key (form answers). Called with `''` it is the prefix every sign-out erases and a key change re-seals.
   */
  sealedLocalDraft: (userId: string, slot: string) =>
    `canari_sealed_local_draft:v1:${userId}:${slot}`,
  /**
   * `mail/mailLocalDraft.ts`: a mail being written, SEALED under the device key (a school mail is
   * private text). Its slot names the mailbox. Called with `''` it is the prefix the mailbox sign-out,
   * a closed mailbox and every Canari sign-out erase.
   */
  mailLocalDraft: (userId: string, slot: string) => `canari_mail_local_draft:v1:${userId}:${slot}`,
  /**
   * `mail/mailLocalCopy.ts`: the device copy of the school mailbox (its account, folder tree, the
   * latest conversations of each folder opened and the threads opened), SEALED under the device key
   * (decision 14 of 2026-11-30). Called with `''` it is the prefix the mailbox sign-out, a closed
   * mailbox, every Canari sign-out and the account deletion erase.
   */
  mailLocalCopy: (userId: string, slot: string) => `canari_mail_local_copy:v1:${userId}:${slot}`,
  /**
   * `mail/mailOutbox.svelte.ts`: the sends and folder actions owed to the school mailbox, one entry
   * each, SEALED under the device key (decision 14 of 2026-11-30). Called with `''` it is the prefix
   * the same erasures as {@link ACCOUNT_KEY.mailLocalCopy} reach.
   */
  mailOutbox: (userId: string, slot: string) => `canari_mail_outbox:v1:${userId}:${slot}`,
  /**
   * `timetable/personalLayerSync.ts`: the Calendrier's personal layer (hidden sessions, notes, own slots,
   * subject colours), SEALED under the device key. It is the member's data, told to their other devices
   * through "Mes notes": a chosen sign-out and the account deletion erase it, an expired session keeps it.
   */
  timetablePersonal: (userId: string, slot: string) =>
    `canari_timetable_personal:v1:${userId}:${slot}`,
  /**
   * `timetable/personalLayerLost.ts`: a content-free mark that this device dropped a personal-layer
   * snapshot it was sent, so it announces its own at the next flush.
   */
  timetablePersonalLost: (userId: string) => `canari_timetable_personal_lost:v1:${userId}`,
  /**
   * `workspaceSnapshot.ts`: the account's last community list, drawn before the network answers.
   * Called with `''` it is the prefix every sign-out erases.
   */
  workspaceSnapshot: (userId: string) => `canari_workspace_snapshot:v1:${userId}`,
  /**
   * `notificationPreferences.svelte.ts`: the last notification settings the server ANSWERED for the
   * account, in the read's wire shape - decided on when a later read fails or the session is offline.
   * Called with `''` it is the prefix every sign-out erases.
   */
  notificationPreferences: (userId: string) => `canari_notification_preferences:v1:${userId}`,
  /** `deviceKeyGate.ts`: the device-key change epoch. */
  deviceKeyEpoch: (userId: string) => `canari-device-key-epoch:${userId}`,
  /** `conversations.ts`: the archived conversation ids (lower-cased, as it always was). */
  archivedConversations: (userId: string) =>
    `canari_archived_conversations_${userId.toLowerCase()}`,
  /**
   * `departureNotices.ts`: the ids of the "X left" lines already drawn from the server's record, so
   * a line removed locally does not come back.
   */
  departuresDrawn: (userId: string) => `canari_departures_drawn:v1:${userId}`,
  /** `noHolder.svelte.ts`: conversations the user took off their list because no holder came back. */
  unopenableHidden: (userId: string) => `canari_unopenable_hidden:v1:${userId}`,
  /** `kindRewriteRefused.svelte.ts`: conversations whose heal was refused for a rewritten kind. */
  kindRewriteRefused: (userId: string) => `canari_kind_rewrite_refused:v1:${userId}`,
  /** `seenLedgerBounds.ts`: the index of the per-group seen ledgers. */
  seenCipherIndex: (userId: string) => `history_seen_cipher_index:${userId}`,
  /**
   * `graine/historyAnswered.ts`: the history asks answered "I hold nothing" - every community of the
   * account in one key, other members' ids included, all written by this account's device.
   */
  historyHeldNothing: (userId: string) => `canari_graine_history_held_nothing:v1:${userId}`,
  /**
   * `graine/stateSeedNotes.ts`: per community, per sealed state record, the counter and session id
   * of the record this device has OPENED - the only state sessions the retention sweep keeps.
   */
  stateSeedNotes: (userId: string) => `canari_graine_state_seed_notes:v1:${userId}`,
  /**
   * `graine/stateIntentJournal.ts`: the sealed state writes this device has begun and not ended
   * (ciphertext and ids only; the seed and the signing secret live in the sealed session store).
   */
  stateWriteIntents: (userId: string) => `canari_graine_state_write_intents:v1:${userId}`,
  /** `graine/stateIntentJournal.ts`: sessions of ended state writes still owed a drop (ids only). */
  stateSessionDrops: (userId: string) => `canari_graine_state_session_drops:v1:${userId}`,
  /** `wantedNicknames.ts`: the nicknames still owed a sealed record, each sealed under the device key. */
  stateWantedNicknames: (userId: string) => `canari_graine_state_wanted_nicknames:v1:${userId}`,
  /**
   * `chat/joinPush.ts`: the Welcomes this device has already sent its join push for - group, device
   * and a fingerprint of the Welcome's bytes, a bounded FIFO.
   */
  joinPushesSent: (userId: string) => `mls_join_pushes_sent:v1:${userId}`,
  /**
   * `chat/registerOwed.ts`: the conversations this device was admitted to whose state (the nickname
   * register, pins, floor, read marks) it has not received yet - it asks for it until it has.
   */
  registerOwed: (userId: string) => `mls_register_owed:v1:${userId}`,
  /**
   * `chat/historyAddressing.ts`: the admissions whose inviter's push this device still awaits (group,
   * inviter), so a page started after the Welcome accepts the push the admission solicited.
   */
  historyJoinAsks: (userId: string) => `mls_history_join_asks:v1:${userId}`,
  /**
   * `chat/historyAddressing.ts`: the request ids of the history asks this device made and that no
   * answerer closed yet - ids only, never the key that opens an answer, which stays in page memory.
   */
  historyAsksMade: (userId: string) => `mls_history_asks_made:v1:${userId}`,
  /**
   * `chat/notepadMigration.ts`: the server has said this account holds no notepad (moved, or never
   * written), so later sessions ask nothing. Wiped with the account: the next sign-in asks once more.
   */
  notepadMoved: (userId: string) => `canari.notepad-moved.${userId}`,
  /**
   * `chat/historyGrant.ts`: the history grants this device ISSUED to a newcomer (owner, 2026-11-25) -
   * what it answers the newcomer's grant ask from, so a reload between the press and the ask still
   * answers it.
   */
  historyGrantsIssued: (userId: string) => `mls_history_grants_issued:v1:${userId}`,
  /**
   * `graine/admissionGate.ts`: what this device recorded by itself about who is admitted - per
   * community the roots and the admissions it verified. Other members' ids, written by this
   * account's device.
   */
  admissionLedger: (userId: string) => `canari_graine_admission_ledger:v1:${userId}`,
  /**
   * `graine/historyClosedSeen.ts`: the communities whose past this device was last told is closed
   * (`joined`) - community ids only, so a switch to `shared` re-asks their past.
   */
  historyClosedSeen: (userId: string) => `canari_graine_history_closed_seen:v1:${userId}`,
  /**
   * `graine/forgetOwed.ts`: the communities whose Graine purge (seeds, distribution groups) could
   * not run to its end on this device - community ids only. Drained when the session's Graine
   * wiring is next installed, so a purge that found no runtime is owed, never lost.
   */
  // Lower-cased HERE, once: a wipe of `Alice` must reach what was written for `alice`.
  graineForgetOwed: (userId: string) => `canari_graine_forget_owed:v1:${userId.toLowerCase()}`,
  /**
   * `graine/pagedHistoryAnswer.ts`: per community, the history ask in flight and which pages of a
   * paged answer to it arrived - request ids and page numbers only, no key material.
   */
  pagedHistoryAnswer: (userId: string) => `canari_graine_paged_history_answer:v1:${userId}`,
  /**
   * `salonUnsent.ts`: the PLAINTEXT of salon messages not yet sent (lower-cased, as it always was) -
   * the one key here whose content alone makes leaving it behind a leak.
   */
  salonUnsent: (userId: string) => `canari.salon-unsent.${userId.toLowerCase()}`,
  /**
   * `salonUnsent.ts`: the FILE entries of the unsent ledger (a salon attachment kept for a restart: its
   * descriptor and the key that opens the bytes in the outbox blob store), apart from the texts so a
   * build that predates them never reads one as an empty text (lower-cased).
   */
  salonUnsentFiles: (userId: string) => `canari.salon-unsent-files.${userId.toLowerCase()}`,
  /**
   * `chat/owedWrites.ts`: the writes owed to the server whatever the page's life - a salon edit, a
   * salon reaction, a moderation report - each with its client id and payload (lower-cased). Content
   * of the account's own composing, so the deletion erases it; a sign-out keeps it, owed to that
   * account's next session and never sent under another.
   */
  owedWrites: (userId: string) => `canari.owed-writes.${userId.toLowerCase()}`,
  /** `chat/owedWrites.ts`: the client ids of owed writes the server REFUSED, read by the other tabs. */
  owedWritesRefused: (userId: string) => `${ACCOUNT_KEY.owedWrites(userId)}:refused`,
  /** `salonReadMarkQueue.ts`: the salon read marks still owed to the server (lower-cased). */
  salonReadMarks: (userId: string) => `canari.salonReadMarks.${userId.toLowerCase()}`,
  /**
   * `salonReadMarkQueue.ts`: the DM and group read marks still owed to the outbox, written before
   * 2026-10-31 and so on the authors' `sentAt` clock (lower-cased). Read, flushed as `{at}`, never
   * written again.
   */
  dmReadMarks: (userId: string) => `canari.dmReadMarks.${userId.toLowerCase()}`,
  /**
   * `salonReadMarkQueue.ts`: the DM and group read marks still owed to the outbox since 2026-10-31,
   * on the SERVER's clock (lower-cased). A key of its own, because a bare number cannot say which
   * clock it is on and the two leave as different frames.
   */
  dmServerReadMarks: (userId: string) => `canari.dmServerReadMarks.${userId.toLowerCase()}`,
  /**
   * `serverClock.ts`: the newest instant the server stated to this account on this device - one
   * number, the ceiling of its own server-clock read marks (lower-cased).
   */
  serverClock: (userId: string) => `canari.serverClock.${userId.toLowerCase()}`,
  /**
   * `controlRefusals.svelte.ts`: the reactions, edits, pins and deletes the outbox refused, still
   * offered for Retry - message and group ids, an emoji and instants, never a message's text.
   */
  controlRefusals: (userId: string) => `canari_control_refusals:v1:${userId}`,
  /**
   * `deviceNotices.svelte.ts`: the "new device on your account" alerts not yet seen, and the keys
   * already announced (`userId:deviceId|fingerprint`) - device ids and key fingerprints, no secret.
   */
  deviceNotices: (userId: string) => `canari_device_notices:v1:${userId}`,
  /**
   * `ownDeviceFingerprints.ts`: the key fingerprints this device kept of the account's own devices
   * (`userId:deviceId|fingerprint`) and whether the one-time baseline was taken - public
   * identifiers, no secret.
   */
  ownDeviceFingerprints: (userId: string) => `canari_own_device_fingerprints:v1:${userId}`,
  /**
   * `feedStoreEpoch.ts`: the account's stored-feed epoch. Called with `''` it is the prefix a
   * sign-out enumerates to end EVERY account's epoch.
   */
  feedStoreEpoch: (userId: string) => `canari_feed_store_epoch:v1:${userId}`,
  /**
   * `peerNameDirectory.ts`: the sealed peer-name directory's OWN epoch (not the feed's), ended by a
   * sign-out or a change of account. Called with `''` it is the prefix `endPeerNames` enumerates.
   */
  peerNamesEpoch: (userId: string) => `canari_peer_names_epoch:v1:${userId}`,
  /** `hex.ts`: the MLS state of builds that kept it in `localStorage`, read once and migrated. */
  legacyMlsAutosave: (userId: string) => `mls_autosave_${userId}`,
  /**
   * `sessionAuth.ts`: when the account last opened a session - in `localStorage` AND, on Tauri, in
   * the {@link SESSION_META_STORE} native store, which the deletion clears too.
   */
  lastActive: (userId: string) => `canari_last_active:${userId}`,
  /**
   * `migration.ts`: one conversation of the builds that kept them in PLAINTEXT `localStorage`, read
   * once and migrated. NOT swept as a prefix: `_` is in the id allowlist, so `canari_conv_a_` also
   * opens account `a_b`'s keys - see {@link legacyConversationKeysIn} for the rule that is.
   */
  legacyConversation: (userId: string, contactName: string) =>
    `canari_conv_${userId}_${contactName}`,
  /**
   * `restoreKey.ts`: the current session of the account has registered its restore key
   * (WP-RESTORE-1, Android). Called with `''` it is the prefix every session mint and sign-out drops.
   */
  restoreKeyRegistered: (userId: string) => `canari_restore_registered:${userId}`,
  /**
   * `deviceRecoveryCode.ts`: this device's backup recovery code, SEALED under the device key - one
   * code for every backup the device exports (decision of 2026-10-22).
   */
  backupRecoveryCode: (userId: string) => `canari_backup_recovery_code:v1:${userId}`,
  /**
   * `deviceRecoveryCode.ts`: set when the move to the hardware-held key re-sealed existing data, so
   * backups made before it no longer open here; cleared by the next export.
   */
  backupOwedAfterKeyMove: (userId: string) => `canari_backup_owed_after_key_move:v1:${userId}`,
  /**
   * `mail/sealedMailPassword.ts`: the school mailbox's password, SEALED under the device key, kept
   * only when the user ticked "remember" (docs/wiki/mail-client.md D6). Erased with the mail data
   * when the mailbox is closed (D8, `mail/mailLocalData.ts`).
   */
  mailSealedPassword: (userId: string) => `canari_mail_sealed_password:v1:${userId}`,
  /**
   * `mail/mailWatchCursor.ts`: the new-mail watcher's high-water mark - the mailbox address and the
   * highest inbox item id already considered, never a subject or a sender - so a message is notified
   * once across restarts (lot 4). Erased with the mail data (D8).
   */
  mailWatchCursor: (userId: string) => `canari_mail_watch_cursor:v1:${userId}`,
  /**
   * `mail/mailWatchSwitch.svelte.ts`: whether this account wants new-mail notifications on THIS
   * device ("Notifications de nouveaux mails", off by default). Erased with the mail data (D8).
   */
  mailNotifications: (userId: string) => `canari_mail_notifications:v1:${userId}`,
  /**
   * `mail/mailWatchSwitch.svelte.ts`: `'1'` once the first-opening card asking to be told of new mail
   * was answered, or the switch was ever set, on THIS device - the card is never shown again. Erased
   * with the mail data (D8): a closed mailbox opened anew is a first opening.
   */
  mailNotifPrompt: (userId: string) => `canari_mail_notif_prompt:v1:${userId}`,
  /**
   * `mail/mailFont.ts`: the typeface this account picked in the mail composer, on THIS device
   * (absent = the client's default). Erased with the mail data (D8).
   */
  mailComposeFont: (userId: string) => `canari_mail_compose_font:v1:${userId}`,
  /**
   * `mail/mailSentReactions.ts`: the ids of the reactions the school mailbox ANSWERED a send for, so a
   * reaction already sent is shown as sent and never sent twice. Hashes only, no address or subject.
   * Erased with the mail data (D8).
   */
  mailSentReactions: (userId: string) => `canari_mail_sent_reactions:v1:${userId}`,
  /**
   * `mail/mailGravatarSwitch.svelte.ts`: `'0'` when this account turned OFF the Gravatar of non-member
   * mail senders on THIS device (on by default, so absent = on). DELIBERATELY KEPT by the D8 erasure of
   * a closed mailbox and by a sign-out (review of #4323): it names one account and reveals nothing to
   * another reader, and wiping an opt-out would turn the sending back on behind the member's back
   * (charter 1 and 3, D14). Only the ACCOUNT's deletion sweeps it, with everything else of an
   * account that no longer exists.
   */
  mailGravatar: (userId: string) => `canari_mail_gravatar:v1:${userId}`,
  /**
   * `mail/mailSwipeSetting.svelte.ts`: JSON `{left, right}`, the action each swipe of a mail row does
   * on THIS device (absent = the defaults). Mail preferences do not sync, so neither does this. A
   * display preference, erased with the account's local data.
   */
  mailSwipe: (userId: string) => `canari_mail_swipe:v1:${userId}`,
  /**
   * `mail/mailListDensity.svelte.ts`: `1`, `2` or `3`, the lines a mail row's preview takes on THIS device
   * (absent = one). A display preference that does not sync, erased with the account's local data.
   */
  mailPreviewLines: (userId: string) => `canari_mail_preview_lines:v1:${userId}`,
  /**
   * `services/promptDeclinePolicy.ts`: how many times this account answered "later" to one of the
   * app's asking prompts on THIS device (`prompt` is its id, e.g. `push`) - a bare count, or the
   * limit once the person acted on it. Erased with the account's local data.
   */
  promptDeclines: (userId: string, prompt: string) =>
    `canari_prompt_declines:v1:${userId}:${prompt}`,
  /**
   * `guidance/seenHelps.svelte.ts`: the first-time helps this account has seen, and those whose
   * record the server has not acknowledged yet - help ids only. The server's `help_seen` is the
   * truth; this is the optimistic copy that keeps a help from replaying offline.
   */
  seenHelps: (userId: string) => `canari_seen_helps:v1:${userId}`,
  /**
   * `navigation/placeSeen.svelte.ts`: per tab (chat, communities, mail), the unread total the reader
   * last accounted for - what turns the tab's red badge yellow once looked at. Numbers only.
   */
  placeSeen: (userId: string) => `canari_place_seen:v1:${userId}`,
  /**
   * `birthdays/birthdaysToday.svelte.ts`: whether the account has entered a birthday - one boolean
   * about the account itself, never the date - so the feed's prompt card is decided before the
   * session refresh answers (slow-link chantier, gap 1).
   */
  ownBirthdayKnown: (userId: string) => `canari_own_birthday:v1:${userId}`,
  /**
   * `stores/announcement.svelte.ts`: the platform announcement the server last said was waiting for
   * this account, with the client version it was asked for - drawn at the next opening before the
   * session refresh answers, and only by that same client version.
   */
  pendingAnnouncement: (userId: string) => `canari_announcement:v1:${userId}`,
  /** No longer written; removed by the device reset and the deletion where an old build left it. */
  syncGuideSeen: (userId: string) => `canari_sync_guide_seen_${userId}`,
  /**
   * `conversationNicknames.svelte.ts`: one DM's or group's nickname register - names other members
   * set, so text about people: erased at sign-out as well as by the deletion.
   */
  conversationNicknames: (userId: string, groupId: string) =>
    `canari_nicknames:v1:${userId}:${groupId}`,
  /**
   * `pinStore.svelte.ts`: one conversation's pin register - message ids and dates, never a
   * message's text. Per account, so two accounts sharing a conversation on one install never share it.
   */
  conversationPins: (userId: string, conversationId: string) =>
    `canari_pins:v1:${userId}:${conversationId}`,
  /** `history.ts`: the processed-ciphertext fingerprints of one group. */
  seenCipher: (userId: string, groupId: string) => `history_seen_cipher:${userId}:${groupId}`,
  /** `history.ts`: the last stream id fetched for one group. */
  lastStreamId: (userId: string, groupId: string) => `history_last_stream_id:${userId}:${groupId}`,
  /** `history.ts`: the retry counters of one group's undecryptable frames. */
  retryCipher: (userId: string, groupId: string) => `history_retry_cipher:${userId}:${groupId}`,
  /** `historyReconcile.ts`: when this device was last connected. */
  lastConnected: (userId: string, deviceId: string) =>
    `history_last_connected:${userId}:${deviceId}`,
  /** `historyReconcile.ts`: the history audit generation of this device. */
  historyAudit: (userId: string, deviceId: string) => `history_audit:${userId}:${deviceId}`,
  /** `historyReconcile.ts`: the groups asked within a sweep that was cut short. */
  openSweep: (userId: string, deviceId: string) => `history_open_sweep:${userId}:${deviceId}`,
  /** `notReadyRegistry.ts`: since when one group has been not-ready-and-recoverable. */
  notReadySince: (userId: string, groupId: string) => `mls_not_ready_since:${userId}:${groupId}`,
  /**
   * `unresolvedRetries.ts`: how many passes in a row ended with one group in one dead-end-shaped state
   * (`rest` is `<kind>:<groupId>`), so a retry that never ends is counted instead of invisible.
   */
  unresolvedPasses: (userId: string, rest: string) => `mls_unresolved_passes:${userId}:${rest}`,
  /** `WebMlsService` / `TauriMlsService`: the name this device announces for the account. */
  deviceName: (userId: string, deviceId: string) => `device-name:${userId}:${deviceId}`,
  /** `leafRefresh.ts`: when this device's own commits last replaced its leaf, per group. */
  leafRefresh: (userId: string, deviceId: string) => `mls_leaf_refresh:${userId}:${deviceId}`,
  /**
   * `refusedDevices.ts`: the devices THIS device refused for a changed key, never fetched again - a
   * JSON array of `userId:deviceId`, keyed by this device because the pins are its own.
   */
  refusedDevices: (userId: string, deviceId: string) => `mls_refused_devices:${userId}:${deviceId}`,
  /**
   * `minesweeper/pendingSubmits.ts`: the won ranked games whose submit the server has not ANSWERED -
   * challenge id and the timed move log, resent until answered.
   */
  minesweeperPendingSubmits: (userId: string) => `canari_minesweeper_pending_submits:v1:${userId}`,
  /**
   * `minesweeper/spareChallenge.ts`: the ONE ranked challenge this device holds in advance, so a
   * ranked game can start offline - its id and seed, no secret (the seed is the client's to see).
   */
  minesweeperSpareChallenge: (userId: string) => `canari_minesweeper_spare_challenge:v1:${userId}`,
  /** `minesweeper/inProgress.ts`: the game being played (board, timed moves, challenge), so a crash does not lose it. */
  minesweeperInProgress: (userId: string) => `canari_minesweeper_in_progress:v1:${userId}`,
} as const;

/** The Tauri store (`@tauri-apps/plugin-store`) that mirrors {@link ACCOUNT_KEY}`.lastActive`. */
export const SESSION_META_STORE = 'session-meta.json';

/**
 * THE PLATFORM-KEYSTORE ALIAS of one account's device key - not a `localStorage` key, but named by
 * the same two ids, and the ONE builder every TypeScript caller uses (the unlock, the biometric
 * toggle, the key rotation, the device reset and the deletion). The native side builds the same
 * shape in `commands/mls.rs` and `commands/push.rs`; this is the TypeScript half.
 */
export function keystoreAlias(userId: string, deviceId: string): string {
  return `mls_device_key_${userId}_${deviceId}`;
}

/** The account-id allowlist, shared with the native `remove_user_database` (`storage.rs`). */
const WIPEABLE_ACCOUNT_ID = /^[A-Za-z0-9_.@-]{1,255}$/;

/** Whether `userId` may name the keys, databases and files an account deletion removes. */
export function isWipeableAccountId(userId: string): boolean {
  return WIPEABLE_ACCOUNT_ID.test(userId);
}

/** The exact keys of `userId`. */
function exactKeys(userId: string): string[] {
  return [
    ACCOUNT_KEY.sendRatchetLedger(userId),
    ACCOUNT_KEY.deviceId(userId),
    ACCOUNT_KEY.enrolmentPending(userId),
    ACCOUNT_KEY.rotationFailures(userId),
    ACCOUNT_KEY.visitorAccount(userId),
    ACCOUNT_KEY.visitorTakeover(userId),
    ACCOUNT_KEY.pinProven(userId),
    ACCOUNT_KEY.feedSeenUpTo(userId),
    ACCOUNT_KEY.minesweeperOwedDeclares(userId),
    ACCOUNT_KEY.pinSaltSealedUnder(userId),
    ACCOUNT_KEY.retiringDeviceIds(userId),
    ACCOUNT_KEY.owedInvitations(userId),
    ACCOUNT_KEY.selfArriving(userId),
    ACCOUNT_KEY.owedRemovalNotices(userId),
    ACCOUNT_KEY.addLockMarkers(userId),
    ACCOUNT_KEY.deviceKeyEpoch(userId),
    ACCOUNT_KEY.archivedConversations(userId),
    ACCOUNT_KEY.unopenableHidden(userId),
    ACCOUNT_KEY.departuresDrawn(userId),
    ACCOUNT_KEY.kindRewriteRefused(userId),
    ACCOUNT_KEY.seenCipherIndex(userId),
    ACCOUNT_KEY.agendaSpaceFilter(userId),
    ACCOUNT_KEY.timetableSnapshot(userId),
    ACCOUNT_KEY.menuSnapshot(userId),
    ACCOUNT_KEY.timetablePersonalLost(userId),
    ACCOUNT_KEY.agendaAssociationFilter(userId),
    ACCOUNT_KEY.directoryView(userId),
    ACCOUNT_KEY.recentSearches(userId),
    ACCOUNT_KEY.postComposerDraft(userId),
    ACCOUNT_KEY.workspaceSnapshot(userId),
    ACCOUNT_KEY.notificationPreferences(userId),
    ACCOUNT_KEY.historyHeldNothing(userId),
    ACCOUNT_KEY.stateSeedNotes(userId),
    ACCOUNT_KEY.stateWriteIntents(userId),
    ACCOUNT_KEY.stateSessionDrops(userId),
    ACCOUNT_KEY.stateWantedNicknames(userId),
    ACCOUNT_KEY.joinPushesSent(userId),
    ACCOUNT_KEY.registerOwed(userId),
    ACCOUNT_KEY.historyJoinAsks(userId),
    ACCOUNT_KEY.historyAsksMade(userId),
    ACCOUNT_KEY.notepadMoved(userId),
    ACCOUNT_KEY.historyGrantsIssued(userId),
    ACCOUNT_KEY.admissionLedger(userId),
    ACCOUNT_KEY.historyClosedSeen(userId),
    ACCOUNT_KEY.graineForgetOwed(userId),
    ACCOUNT_KEY.pagedHistoryAnswer(userId),
    ACCOUNT_KEY.salonUnsent(userId),
    ACCOUNT_KEY.salonUnsentFiles(userId),
    ACCOUNT_KEY.owedWrites(userId),
    ACCOUNT_KEY.owedWritesRefused(userId),
    ACCOUNT_KEY.salonReadMarks(userId),
    ACCOUNT_KEY.dmReadMarks(userId),
    ACCOUNT_KEY.dmServerReadMarks(userId),
    ACCOUNT_KEY.serverClock(userId),
    ACCOUNT_KEY.controlRefusals(userId),
    ACCOUNT_KEY.deviceNotices(userId),
    ACCOUNT_KEY.ownDeviceFingerprints(userId),
    ACCOUNT_KEY.feedStoreEpoch(userId),
    ACCOUNT_KEY.peerNamesEpoch(userId),
    ACCOUNT_KEY.legacyMlsAutosave(userId),
    ACCOUNT_KEY.syncGuideSeen(userId),
    ACCOUNT_KEY.seenHelps(userId),
    ACCOUNT_KEY.placeSeen(userId),
    ACCOUNT_KEY.ownBirthdayKnown(userId),
    ACCOUNT_KEY.pendingAnnouncement(userId),
    ACCOUNT_KEY.lastActive(userId),
    ACCOUNT_KEY.restoreKeyRegistered(userId),
    ACCOUNT_KEY.backupRecoveryCode(userId),
    ACCOUNT_KEY.backupOwedAfterKeyMove(userId),
    ACCOUNT_KEY.mailSealedPassword(userId),
    ACCOUNT_KEY.mailWatchCursor(userId),
    ACCOUNT_KEY.mailNotifications(userId),
    ACCOUNT_KEY.mailNotifPrompt(userId),
    ACCOUNT_KEY.mailComposeFont(userId),
    ACCOUNT_KEY.mailSentReactions(userId),
    ACCOUNT_KEY.mailGravatar(userId),
    ACCOUNT_KEY.mailSwipe(userId),
    ACCOUNT_KEY.mailPreviewLines(userId),
    ACCOUNT_KEY.minesweeperPendingSubmits(userId),
    ACCOUNT_KEY.minesweeperSpareChallenge(userId),
    ACCOUNT_KEY.minesweeperInProgress(userId),
  ];
}

/** The prefixes of `userId`'s two-part keys: each builder with an empty second part. */
function keyPrefixes(userId: string): string[] {
  return [
    ACCOUNT_KEY.seenCipher(userId, ''),
    ACCOUNT_KEY.conversationNicknames(userId, ''),
    ACCOUNT_KEY.conversationPins(userId, ''),
    ACCOUNT_KEY.lastStreamId(userId, ''),
    ACCOUNT_KEY.retryCipher(userId, ''),
    ACCOUNT_KEY.lastConnected(userId, ''),
    ACCOUNT_KEY.historyAudit(userId, ''),
    ACCOUNT_KEY.openSweep(userId, ''),
    ACCOUNT_KEY.notReadySince(userId, ''),
    ACCOUNT_KEY.unresolvedPasses(userId, ''),
    ACCOUNT_KEY.deviceName(userId, ''),
    ACCOUNT_KEY.leafRefresh(userId, ''),
    ACCOUNT_KEY.refusedDevices(userId, ''),
    ACCOUNT_KEY.postCommentDraft(userId, ''),
    ACCOUNT_KEY.localDraft(userId, ''),
    ACCOUNT_KEY.sealedLocalDraft(userId, ''),
    ACCOUNT_KEY.mailLocalDraft(userId, ''),
    ACCOUNT_KEY.mailLocalCopy(userId, ''),
    ACCOUNT_KEY.mailOutbox(userId, ''),
    ACCOUNT_KEY.timetablePersonal(userId, ''),
    ACCOUNT_KEY.promptDeclines(userId, ''),
  ];
}

/** The exact-key builders whose key ends in the id AS WRITTEN, so a key names its account back. */
const ID_NAMING_KEYS = [
  ACCOUNT_KEY.deviceId,
  ACCOUNT_KEY.sendRatchetLedger,
  ACCOUNT_KEY.deviceKeyEpoch,
  ACCOUNT_KEY.seenCipherIndex,
  ACCOUNT_KEY.feedStoreEpoch,
  ACCOUNT_KEY.peerNamesEpoch,
] as const;

/**
 * The OTHER account ids this device holds data for that differ from `userId` only by letter case.
 *
 * TWO IDS THAT CASE-FOLD TOGETHER SHARE STORAGE. Four keys lower-case the id (`archivedConversations`,
 * `salonUnsent`, `salonReadMarks`, `dmReadMarks`, `dmServerReadMarks`, `serverClock`), and the native database file `canari_<id>.db`
 * lives on a case-INSENSITIVE filesystem on Windows and macOS: wiping `Abc` there would remove
 * `abc`'s unsent texts and its database. MiConnect subjects are not promised to be case-distinct-safe, so a deletion
 * asks this first and REFUSES when it is not empty - never a guess at which rows are whose.
 */
export function caseCollidingAccountIdsIn(store: Storage, userId: string): string[] {
  const folded = userId.toLowerCase();
  const prefixes = ID_NAMING_KEYS.map((build) => build(''));
  const found = new Set<string>();
  for (let i = 0; i < store.length; i++) {
    const key = store.key(i);
    if (key === null) continue;
    for (const prefix of prefixes) {
      if (!key.startsWith(prefix)) continue;
      const id = key.slice(prefix.length);
      if (id !== userId && id.toLowerCase() === folded) found.add(id);
    }
  }
  return [...found];
}

/**
 * `userId`'s legacy plaintext conversation keys ({@link ACCOUNT_KEY}`.legacyConversation`), split
 * into the ones PROVEN to be its own and the ones that may be another account's.
 *
 * THE RULE: `canari_conv_<id>_<rest>` is proven `<id>`'s when `<rest>` holds no `_`. Any account
 * whose id STARTS with `<id>_` - the only kind that can share the prefix - writes
 * `canari_conv_<id>_<more>_<contact>`, whose rest always holds one. A rest WITH a `_` (a contact
 * name carrying one, or another account's key) cannot be told apart, so it is `ambiguous`: kept, and
 * the deletion says how many.
 */
export function legacyConversationKeysIn(
  store: Storage,
  userId: string
): { proven: string[]; ambiguous: string[] } {
  const prefix = ACCOUNT_KEY.legacyConversation(userId, '');
  const proven: string[] = [];
  const ambiguous: string[] = [];
  for (let i = 0; i < store.length; i++) {
    const key = store.key(i);
    if (key === null || !key.startsWith(prefix)) continue;
    const rest = key.slice(prefix.length);
    if (rest.length > 0 && !rest.includes('_')) proven.push(key);
    else ambiguous.push(key);
  }
  return { proven, ambiguous };
}

/**
 * The keys of `store` that belong to `userId`, and ONLY those: an ALLOWLIST of the shapes above, so
 * a key nobody listed is never removed. Throws for an id {@link isWipeableAccountId} refuses.
 * The legacy conversations are included only where PROVEN ({@link legacyConversationKeysIn}).
 */
export function accountLocalStorageKeysIn(store: Storage, userId: string): string[] {
  if (!isWipeableAccountId(userId)) {
    throw new Error('refusing an account id outside the allowlist');
  }
  const exact = new Set(exactKeys(userId));
  const prefixes = keyPrefixes(userId);
  const found: string[] = [];
  for (let i = 0; i < store.length; i++) {
    const key = store.key(i);
    if (key === null) continue;
    if (exact.has(key) || prefixes.some((p) => key.startsWith(p))) found.push(key);
  }
  found.push(...legacyConversationKeysIn(store, userId).proven);
  return found;
}

/** The builders whose key is `<prefix><id>` with nothing after the id: each names its account back. */
const ACCOUNT_ID_SUFFIX_KEYS = [
  ACCOUNT_KEY.deviceId,
  ACCOUNT_KEY.sendRatchetLedger,
  ACCOUNT_KEY.visitorAccount,
  ACCOUNT_KEY.pinProven,
  ACCOUNT_KEY.pinSaltSealedUnder,
  ACCOUNT_KEY.workspaceSnapshot,
  ACCOUNT_KEY.notificationPreferences,
  ACCOUNT_KEY.deviceKeyEpoch,
  ACCOUNT_KEY.seenCipherIndex,
  ACCOUNT_KEY.owedInvitations,
] as const;

/**
 * Every account id this store holds a per-account key for - the WIDEST answer to "who lives on this
 * install", read from many key families and not from the device-id key alone, because an account
 * that signed in without recording a device id still leaves a PIN, a workspace or a visitor key.
 * Used to decide whether a device-wide cache may be emptied, so it errs towards more ids.
 *
 * @throws when the store cannot be enumerated (the caller must read that as "unknown", never "empty")
 */
export function accountIdsIn(store: Storage): Set<string> {
  const prefixes = ACCOUNT_ID_SUFFIX_KEYS.map((build) => build(''));
  const ids = new Set<string>();
  for (let i = 0; i < store.length; i++) {
    const key = store.key(i);
    if (key === null) continue;
    for (const prefix of prefixes) {
      if (key.startsWith(prefix) && key.length > prefix.length) ids.add(key.slice(prefix.length));
    }
  }
  return ids;
}
