## P3 - the post composer and comment drafts keep their own keys and code; move them onto the shared draft helper (2026-11-30)

target: 1.9.1

`postComposerDraft.ts` and `postCommentDraft.ts` predate `lib/utils/localDraft.ts` (and
`sealedDraftStore.ts`) and each carries its own owned-key, load, save and clear code. Zero duplication
asks for one helper: migrate both onto it (the stored shape and the one-time drop of the unowned legacy
keys of the composer draft stay), delete their key builders from `accountLocalKeys.ts` once the
migration has run for a release, and keep their tests green. Also the backup recovery code's own
copies of the base64 helpers (`crypto/deviceRecoveryCode.ts`) should use `utils/sealedEntry.ts`.
Context: [offline](../offline.md).
