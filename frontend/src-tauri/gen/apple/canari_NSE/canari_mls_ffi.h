#pragma once

// C declarations for the Rust MLS decrypt FFI exported from `libapp.a`
// (src-tauri/src/mobile/ios_ffi.rs). The Notification Service Extension links the
// same static library as the app and calls these leaf functions directly to
// decrypt a push in its own process. They are read-only: none of them persist
// mls.bin. Every `char *` returned here is heap-allocated by Rust and MUST be
// released with `canari_free_string`.

// <stddef.h> for size_t, <stdint.h> for the fixed-width types. Both are needed and neither is
// implied: this header is precompiled as the NSE's bridging header, where nothing else is in
// scope, so a missing include is a build failure in the extension target ALONE - the app target
// links the same libapp.a without ever parsing this file. `uint32_t` arrived with the Graine
// decrypt entry point and <stdint.h> did not, which took out the whole v0.14.1 iOS release.
#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

/// Decrypts an MLS application message. Returns a heap JSON string
/// (`{"ok":true,"text":...}` or `{"ok":false,"reason":...}`); free with canari_free_string.
/// sender_id is the push's own: a frame MLS verified as sent by somebody else is refused with
/// `reason=sender-mismatch` (WP-G2-1b). locale is push_context.json's `locale` ("" when none was
/// mirrored): Rust words the sentences it composes itself in that language (WP-PUSH-I18N).
char *canari_native_decrypt_message(const unsigned char *state_ptr, size_t state_len,
                                    const char *device_key_b64, const char *user_id, const char *device_id,
                                    const char *group_id, const char *sender_id,
                                    const unsigned char *cipher_ptr, size_t cipher_len,
                                    const char *locale);

/// Returns the persisted group's current MLS epoch, or -1 if unknown / unreadable.
/// Used to compute the `sinceEpoch` before an in-memory commit catch-up.
long long canari_native_group_epoch(const unsigned char *state_ptr, size_t state_len,
                                    const char *device_key_b64, const char *user_id, const char *device_id,
                                    const char *group_id);

/// In-memory commit catch-up then decrypt: applies the ordered base64 commits in
/// `commits_json` to reach the message epoch, then decrypts. Never persists mls.bin.
/// Same JSON contract as canari_native_decrypt_message.
char *canari_native_decrypt_message_with_commits(const unsigned char *state_ptr, size_t state_len,
                                                 const char *device_key_b64, const char *user_id,
                                                 const char *device_id, const char *group_id,
                                                 const char *sender_id, const char *commits_json,
                                                 const unsigned char *cipher_ptr, size_t cipher_len,
                                                 const char *locale);

/// Opens a community-channel push sealed under a Graine session (AES-256-GCM, not MLS) against
/// data_dir/graine_seeds.json: Rust reads the session and applies the floor and, under a v2 session,
/// the author, the signature and the AAD (channel-encryption section 21.5). nonce_b64,
/// ciphertext_b64 and signature_b64 are the push's own fields; signature_b64 is "" when it carried
/// none. Same JSON contract as canari_native_decrypt_message. Read-only and lock-free.
/// cache_key_b64 is the install's native cache key the mirror is sealed under, "" when unreadable.
char *canari_native_open_graine_push(const char *data_dir, const char *cache_key_b64,
                                     const char *channel_id,
                                     const char *session_id, uint32_t message_index,
                                     const char *sender_id, const char *nonce_b64,
                                     const char *ciphertext_b64, const char *signature_b64,
                                     const char *locale);

/// Writes the seeds of a key-material frame (the `seeds` array of a graine-key-material refusal)
/// into data_dir/graine_seeds.json, sealed under cache_key_b64, under the file lock every writer
/// takes. Returns how many were kept, or -1 when the payload is not a JSON array or there is no
/// key (nothing is ever written in the clear). Channel-encryption section 19.
int32_t canari_native_store_graine_seeds(const char *data_dir, const char *cache_key_b64,
                                         const char *seeds_json);

/// Whether data_dir/graine_seeds.json holds a session: 1 yes, 0 no, -1 unreadable. The seed itself
/// never leaves Rust.
int32_t canari_native_graine_seed_held(const char *data_dir, const char *cache_key_b64,
                                       const char *channel_id, const char *session_id);

/// Seals one push-cache line under cache_key_b64. NULL when there is no usable key - the caller then
/// writes nothing. Free with canari_free_string.
char *canari_native_seal_cache_line(const char *cache_key_b64, const char *line);

/// Claims the `ownDeviceAdded` keys of a decrypt answer (a JSON array of strings) in the shared
/// device-notice ledger under data_dir (the App Group directory) and returns, as a JSON array, the
/// keys nobody announced before - the ones a "new device on your account" notification is raised
/// for. Caller frees with canari_free_string.
char *canari_native_claim_device_notices(const char *data_dir, const char *keys_json);

/// The title of a push for an UNNAMED group: its other members' first names, the app's rule
/// (mobile/unnamed_group_label.rs). data_dir is the App Group directory holding display_names.json
/// and conversation_nicknames.json, members_json the decrypt answer's `treeMembers` array, locale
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

/// The names this phone holds for a salon, from the sealed channel_names.json under data_dir (the
/// App Group directory in the extension): user_id is push_context.json's account, channel_id the id a
/// salon push carries, cache_key_b64 the install's native cache key. Returns
/// `{"title","workspace","channel"}` or `{"title": null, "reason": <token>}`. Caller frees with
/// canari_free_string.
char *canari_native_channel_names(const char *data_dir, const char *user_id,
                                  const char *channel_id, const char *cache_key_b64);

/// Decrypts an end-to-end-encrypted media blob (AES-256-GCM) into raw plaintext bytes for a
/// notification thumbnail (WP-XP-3). key_b64/iv_b64 are the base64 CEK (32 bytes) + IV (12 bytes)
/// from the MLS-decrypted MediaMsg; cipher_ptr/cipher_len point at the downloaded ciphertext||tag.
/// Writes the plaintext length to out_len and returns a heap buffer to free with canari_free_bytes,
/// or NULL (out_len set to 0) on failure.
unsigned char *canari_native_decrypt_media(const char *key_b64, const char *iv_b64,
                                           const unsigned char *cipher_ptr, size_t cipher_len,
                                           size_t *out_len);

/// Frees a byte buffer returned by canari_native_decrypt_media. len MUST be the value written to
/// out_len by that call.
void canari_free_bytes(unsigned char *ptr, size_t len);

/// The key of one message in the announced-messages ledger (`mobile::announced`):
/// conversation, sender and instant. NULL when it cannot be keyed. Free with canari_free_string.
char *canari_announce_key(const char *conversation, const char *sender, long long at);

/// The key of a queue row in the announced-messages ledger, for a wake notice that knows only the
/// row. NULL for an empty id. Free with canari_free_string.
char *canari_announced_row_key(const char *frame_id);

/// The extension draws the message `key`: 1 first, 0 after the page, -1 ledger failure. The
/// ledger is sealed under `cache_key_b64`, the install's native cache key.
int32_t canari_announced_by_extension(const char *data_dir, const char *cache_key_b64,
                                      const char *key);

/// Frees a string returned by any of the canari_native_* functions above.
void canari_free_string(char *ptr);

/// The App Group STORE directory every shared file lives in (never the container root, which refuses
/// the backup flag): opened on the process's first call - created, excluded from backups, an older
/// build's root entries moved in (`backup_exclusion.rs`). NULL when the container is unavailable.
/// Free with canari_free_string. The extension's `appGroupDir()` is its only caller.
char *canari_app_group_store_dir(void);

/// How this process opened the App Group store: one line (the flag's outcome and the move's counts,
/// no file name), its severity written to `severity` (0 info, 1 warning, 2 error). NULL before the
/// store was opened. Free with canari_free_string.
char *canari_app_group_store_report(int32_t *severity);

#ifdef __cplusplus
}
#endif
