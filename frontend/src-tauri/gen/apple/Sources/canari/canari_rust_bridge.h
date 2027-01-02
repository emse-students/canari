#pragma once

#include <stddef.h>
#include <stdint.h>
#include <stdbool.h>

#ifdef __cplusplus
extern "C" {
#endif

void canari_free_string(char *ptr);

/// The App Group STORE directory every shared file lives in (never the container root, which refuses
/// the backup flag): opened on the process's first call - created, excluded from backups, an older
/// build's root entries moved in (`backup_exclusion.rs`). NULL when the container is unavailable.
/// Free with canari_free_string. Reached through `CanariAppGroupPath` only.
char *canari_app_group_store_dir(void);

/// An extension banner reaches an ACTIVE app: 1 present it (the page stood down for it), 0 its
/// claim was given back, 2 the page's banner announces it, 3 its key left the ledger (present it,
/// recorded again), -1 ledger failure (the claim stands). The ledger is sealed under
/// `cache_key_b64`, the install's native cache key.
int32_t canari_announced_settle_in_front(const char *data_dir, const char *cache_key_b64,
                                         const char *key);

char *canari_native_decrypt_message(
    const unsigned char *state_ptr,
    size_t state_len,
    const char *device_key_b64,
    const char *user_id,
    const char *device_id,
    const char *group_id,
    const char *sender_id,
    const unsigned char *cipher_ptr,
    size_t cipher_len,
    const char *locale);

long long canari_native_group_epoch(
    const unsigned char *state_ptr,
    size_t state_len,
    const char *device_key_b64,
    const char *user_id,
    const char *device_id,
    const char *group_id);

char *canari_native_decrypt_message_with_commits(
    const unsigned char *state_ptr,
    size_t state_len,
    const char *device_key_b64,
    const char *user_id,
    const char *device_id,
    const char *group_id,
    const char *sender_id,
    const char *commits_json,
    const unsigned char *cipher_ptr,
    size_t cipher_len,
    const char *locale);

/// cache_key_b64 is the install's native cache key the mirror is sealed under, "" when unreadable.
char *canari_native_open_graine_push(
    const char *data_dir,
    const char *cache_key_b64,
    const char *channel_id,
    const char *session_id,
    uint32_t message_index,
    const char *sender_id,
    const char *nonce_b64,
    const char *ciphertext_b64,
    const char *signature_b64,
    const char *locale);

/// Writes the seeds of a key-material frame (the `seeds` array of a graine-key-material refusal)
/// into data_dir/graine_seeds.json, sealed under cache_key_b64, under the file lock every writer
/// takes. Returns how many were kept, or -1 when the payload is not a JSON array or there is no
/// key (nothing is ever written in the clear). Channel-encryption section 19.
int32_t canari_native_store_graine_seeds(
    const char *data_dir, const char *cache_key_b64, const char *seeds_json);

/// Whether data_dir/graine_seeds.json holds a session: 1 yes, 0 no, -1 unreadable.
int32_t canari_native_graine_seed_held(
    const char *data_dir, const char *cache_key_b64, const char *channel_id,
    const char *session_id);

/// Seals one push-cache line under cache_key_b64. NULL when there is no usable key - the caller then
/// writes nothing. Free with canari_free_string.
char *canari_native_seal_cache_line(const char *cache_key_b64, const char *line);

/// The title of a push for an UNNAMED group: its other members' first names, the app's rule
/// (mobile/unnamed_group_label.rs). data_dir holds display_names.json and
/// conversation_nicknames.json, members_json is the decrypt answer's `treeMembers` array, locale
/// push_context.json's `locale`. Returns `{"label": ...}` or `{"label": null, "reason": ...}`;
/// The group's own name is read first from the sealed group_names.json, opened with cache_key_b64
/// (the install's native cache key; "" reads nothing).
/// name_statement_json is the decrypt answer's `nameStatement` object ("" none) and server_at_ms the push's
/// server time: the sealed copy learns that name FIRST, by the app's own order, and the answer says what
/// happened in `nameLesson`. declared_kind is the kind the push declared: 1 group, 0 DM (never learned:
/// a DM's title is its peer's), -1 nothing. Caller frees with canari_free_string.
char *canari_native_unnamed_group_title(const char *data_dir, const char *user_id,
                                        const char *group_id, const char *members_json,
                                        const char *locale, const char *cache_key_b64,
                                        const char *name_statement_json, int64_t server_at_ms,
                                        int32_t declared_kind);

/// The names this phone holds for a salon, from the sealed channel_names.json under data_dir:
/// user_id is push_context.json's account, channel_id the id a salon push carries, cache_key_b64 the
/// install's native cache key. Returns `{"title","workspace","channel"}` or
/// `{"title": null, "reason": <token>}`. Caller frees with canari_free_string.
char *canari_native_channel_names(const char *data_dir, const char *user_id,
                                  const char *channel_id, const char *cache_key_b64);

unsigned char *canari_native_decrypt_media(
    const char *key_b64,
    const char *iv_b64,
    const unsigned char *cipher_ptr,
    size_t cipher_len,
    size_t *out_len);

void canari_free_bytes(unsigned char *ptr, size_t len);

int canari_native_process_welcome_background(
    const char *files_dir,
    const unsigned char *state_ptr,
    size_t state_len,
    const char *device_key_b64,
    const char *user_id,
    const char *device_id,
    const char *welcome_b64,
    const char *ratchet_tree_b64);

char *canari_native_send_messages_background(
    const char *files_dir,
    const unsigned char *state_ptr,
    size_t state_len,
    const char *device_key_b64,
    const char *user_id,
    const char *device_id,
    const char *entries_json,
    size_t max_attempts);

char *canari_native_build_text_message_proto(
    const char *message_id,
    long long sent_at,
    const char *content);

char *canari_native_build_read_watermark_proto(long long at);

/// Runs `work(ctx)` holding the outbox mirror lock the page's Rust commands take
/// (`commands/outbox_mirror.rs`). Every read-modify-write of `outbox_pending.ndjson` goes through it
/// (`CanariWithOutboxMirrorLock`). Not reentrant.
void canari_with_outbox_mirror_lock(void *ctx, void (*work)(void *ctx));

/// Appends one outbox line (JSON with an `id`) to `outbox_journal.ndjson` in `data_dir`, synced,
/// under the journal lock ALONE - never the mirror lock above. 1 when queued, 0 (logged) otherwise.
int canari_outbox_journal_append(const char *data_dir, const char *line);

/// Folds the journal and every mirror file moved aside into `outbox_pending.ndjson`; the caller
/// holds the mirror lock. 1 when folded, 0 (logged) otherwise: the journal is kept.
int canari_outbox_fold(const char *data_dir);

/// Replaces `outbox_pending.ndjson` in `data_dir` with `body` DURABLY (a temp file, synced, renamed
/// over, the directory synced); an empty `body` deletes it. The caller holds the mirror lock.
/// 1 when written, 0 (logged) otherwise: the mirror is then as it was.
int canari_outbox_write_mirror(const char *data_dir, const char *body);

/// The SENDABLE entries queued in `data_dir` - the mirror and the journal not folded yet, each id
/// once. -1 (logged) when they could not be read.
int canari_outbox_queued_count(const char *data_dir);

char *canari_native_build_call_hangup_proto(
    const char *message_id,
    long long sent_at,
    const char *call_id,
    const char *device_id,
    unsigned int end_reason);

int canari_native_cleanup_pending_db(const char *files_dir);

void canari_ios_on_resume(void);
void canari_ios_on_pause(void);

/* Whether the page rings an incoming call itself: it holds the gateway socket the caller's invite
   arrives on (Rust `page_ring`). An app in front at the PIN gate holds none, and is rung natively. */
bool canari_ios_page_rings_in_app(void);

/* Whether the foreground guard holds (Rust `foreground_is_active`): the fact a quick reply is routed
   on, as on Android. Held, the native encrypt would be refused and the running page sends the reply;
   released, the page has handed the state over at its leave and the native drain sends it. */
bool canari_ios_foreground_guard_holds(void);
/* Whether the page holds a loaded MLS manager in this process (Rust `live_manager_in_process`).
   Asked by a quick reply only when the guard is released and no push context names the reply's
   account: the page, which needs none, sends it once it runs again. */
bool canari_ios_page_holds_mls(void);
char *canari_native_seal_quick_reply_line(const char *cache_key_b64, const char *line);
/* outcome: 0 sent, 1 failed, 2 pending, 3 returned, 4 lost (`QuickReplyOutcome` in push.rs). */
void canari_ios_set_quick_reply_ack_listener(void (*listener)(const char *reply_id, int32_t outcome));
/* The page's leave flush (`commands::background_flush`): `begin` holds a background task for the
   page's last work before suspension and answers its id (0 when iOS refused one); `end` ends it with
   the page's outcome. */
void canari_ios_set_background_flush_listeners(uint64_t (*begin)(const char *reason),
                                                void (*end)(uint64_t hold, const char *outcome));

/* Whether the page is ringing THIS call itself (its CallService is `incoming` on it, Rust
   `page_ring`). The handover ends an unanswered CallKit ring only on this: a page holding the
   socket may still have skipped that call's invite. */
bool canari_ios_page_rings_call(const char *call_id);

/* Registers the function Rust `page_ring` calls when the page STARTS ringing a call, with its id
   (valid for the call only, on the thread of the Tauri command). Registered, never linked: the
   Rust library is linked into the notification extension too, where that function does not exist.
   NULL removes it. */
void canari_ios_set_page_ringing_listener(void (*listener)(const char *call_id));

/* The share manifest's name, in the app data directory and in the App Group: the native side
   only STATS it (whether a share waits, which Data Protection allows while the device is locked),
   never reads it. Pinned against Rust's PENDING_SHARE_FILE by iosShareExtension.test.ts. */
#define CANARI_SHARE_PENDING_FILE "pending_share.json"

/* A share INTO Canari left by the Share Extension in the App Group (commands/app_group_share.rs):
   carried into the app data and cache directories. Answers one of the codes below, which the
   caller NSLogs - the launch call runs before the Rust logger exists. Pinned against the Rust
   IMPORT_* constants by iosShareExtension.test.ts. */
#define CANARI_SHARE_IMPORT_IMPORTED 1
#define CANARI_SHARE_IMPORT_NOTHING 0
#define CANARI_SHARE_IMPORT_BUSY 2
#define CANARI_SHARE_IMPORT_DROPPED 3
#define CANARI_SHARE_IMPORT_PROTECTED 4
#define CANARI_SHARE_IMPORT_DROPPED_OVER_LOCKED 5
#define CANARI_SHARE_IMPORT_NO_DIRS (-1)
#define CANARI_SHARE_IMPORT_NO_GROUP (-2)
#define CANARI_SHARE_IMPORT_FAILED (-3)
int canari_ios_import_app_group_share(const char *data_dir, const char *cache_dir);

/* The activation mirror's mls.bin half (commands/mls_account_state.rs): the slot's mls.bin copied
   into the App Group for the notification extension - or the copy removed when the slot holds no
   state - UNDER the Rust lock an account switch moves the slot under. Answers one of the codes
   below, which the caller NSLogs. */
#define CANARI_MLS_MIRROR_OK 0
#define CANARI_MLS_MIRROR_NO_DIR (-1)
#define CANARI_MLS_MIRROR_NO_GROUP (-2)
#define CANARI_MLS_MIRROR_FAILED (-3)
int canari_ios_mirror_mls_bin_to_app_group(const char *data_dir);

/* The activation mirror's push_context.json half (commands/push.rs): the app's push context copied
   into the App Group - or the copy removed when the app holds none - UNDER the lock every edit of
   the file takes, each edit copying it itself. Answers one of the CANARI_MLS_MIRROR_* codes above. */
int canari_ios_mirror_push_context_to_app_group(const char *data_dir);

/* Once per process, before the page exists: deletes the share copies no current manifest names,
   the App Group's leftover claim files, and repairs an App Group epoch behind the app's. The
   report is NSLogged by the caller (Rust's CanariShareSweep, same layout; flags are SWEEP_*). */
typedef struct {
  int32_t deleted;
  int32_t leftovers;
  uint32_t flags;
} CanariShareSweep;
#define CANARI_SHARE_SWEEP_ALREADY_RAN (1u << 0)
#define CANARI_SHARE_SWEEP_NO_DIRS (1u << 1)
#define CANARI_SHARE_SWEEP_NO_GROUP (1u << 2)
#define CANARI_SHARE_SWEEP_GROUP_BUSY (1u << 3)
#define CANARI_SHARE_SWEEP_GROUP_LOCK_FAILED (1u << 4)
#define CANARI_SHARE_SWEEP_EPOCH_UNREADABLE (1u << 5)
#define CANARI_SHARE_SWEEP_EPOCH_REPAIRED (1u << 6)
#define CANARI_SHARE_SWEEP_EPOCH_REPAIR_FAILED (1u << 7)
#define CANARI_SHARE_SWEEP_LEFTOVER_FAILED (1u << 8)
#define CANARI_SHARE_SWEEP_PROTECTED (1u << 9)
#define CANARI_SHARE_SWEEP_CLAIM_RESTORED (1u << 10)
#define CANARI_SHARE_SWEEP_CLAIM_LOST (1u << 11)
CanariShareSweep canari_ios_sweep_shared_inboxes(const char *data_dir, const char *cache_dir);

/// The decisions of the away upload (Rust `mobile::away_upload`), for `CanariAwayUpload.mm`.
/// The verdict is 0 sent, 1 drop the session, 2 retry.
bool canari_away_is_upload_id(const char *id);
bool canari_away_url_accepted(const char *url, bool debug);
int32_t canari_away_part_verdict(int32_t status, const char *body);
/// The delay before the next try, or -1 when the part is given up.
int64_t canari_away_next_retry_secs(uint32_t attempt, uint64_t now_secs, uint64_t expires_secs);

#ifdef __cplusplus
}
#endif
