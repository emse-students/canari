# An anonymous answer's copy in "Mes notes" (owner, 2026-11-21; built 2026-12-29)

The owner, on an anonymous production form he had answered: *"je voudrais pouvoir voir ma reponse"*. An
anonymous answer names nobody on the server (**principle 1**: the server keeps no link between the
account and the answer), so the copy cannot come from the server. He refused a copy in one browser's
storage (2026-11-21, "Attendre la discussion"): it travels to the member's own devices through their
end-to-end encrypted conversation with themselves, "Mes notes" (shipped in 1.8.2). The module is
[forms](forms.md#a-respondent-sees-their-own-answer-owner-2026-11-21).

## The flow

Each step can be cut by a kill and replayed. Idempotence is durable state, never a clock; the model is
the notepad's move (`utils/chat/notepadMigration.ts`).

1. **Send.** The fill page, once the server holds an answer to an ANONYMOUS form (sent, waiting in line
   or at the checkout), builds the text of the answer (`answerCopyText`: a heading naming the form, then
   one `question: answer` line per answered question; a file reads as a word, never as its id; Paraglide
   words) and calls `queueAnonymousAnswerCopy` (`answerCopyRuntime.ts`). A named form queues nothing: the
   server gives its answer back (`myAnswers`).
2. **Outbox.** `queueAnswerCopy` SEALS `{ text }` under the device key (AES-256-GCM, `encryption.ts`)
   into `CanariDBFormAnswerCopies_<userId>` (`answerCopyStore.ts`), one row per copy keyed by a
   DERIVED message id (`answerCopyMessageId`: SHA-256 of account, form and a nonce, shaped as a UUID v8
   by `derivedMessageId`, the helper the notepad's move shares). The row holds no plaintext and names no
   form. A failure is logged and never undoes the answer. The database is erased at sign-out
   (`auth.ts`) and with the account (`accountIndexedDbNames`); the store refuses every operation once
   its account is no longer the one signed in.
3. **Drain, leader tab only.** `ChatBackgroundService.svelte` runs `drainAnswerCopies` once the
   conversations are drawn, whenever "Mes notes" appears on the device and whenever a copy is queued
   (`announceAnswerCopyQueued`, this tab or another through a BroadcastChannel). Only a tab whose role is `leader` drains (an undecided one waits and is
   woken by `onLeaderTabChanged`). A pass is BOUND at its start to the account and the device key, and
   `isCurrent` is read before every row and again just before a post: when the session changed, the
   pass ends `aborted` and hands the old account's text to nobody. A pass in flight is
   never doubled: a trigger meanwhile asks for one more pass. Per row, isolated by a `try`: ask the
   device's own store first (`heldAs`) so a replay never queues twice; else post into "Mes notes"
   (`sendTextTo`) under the derived id. The row is deleted once the chat's own encrypted outbox owns the
   message (settled `sent`, `pending` or `failed` with its visible retry, or already held). `not-queued`
   and `gone` keep it. "Mes notes" not on this device yet keeps every row and posts nothing. A row no
   device key can open is dropped and logged at once.
4. **Read back.** A single-answer anonymous form has ONE copy, so its nonce is fixed
   (`SINGLE_ANSWER_NONCE`) and the fill page of an already-answered form finds it again
   (`readAnswerCopy`): the waiting row, else the chat outbox's queued text, else the stored message
   this account authored. It is drawn under "Ta copie, gardee dans tes notes" with a note saying the
   copy is on the member's own devices. No copy found (an answer sent before this shipped, or from
   another device that has not synced) keeps the former note. A form taking SEVERAL answers gets a
   random nonce per answer: each is posted, none is read back (its page is a blank form for the next).

A guest on a public form has no account and no conversation: out of scope.

## What is kept, where, and for how long

- Server: nothing new. The register and the privacy policy are unchanged.
- Device: a sealed row until its message is in the chat's outbox, then the message itself in "Mes notes"
  under the member's own retention for that conversation.

## Tests

`answerCopy.test.ts` (the derived id; the text; the row sealed, opening only under the device key; the
drain order, each settlement, a replay, a waiting "Mes notes", isolation per row, a row never openable;
the read-back order; the store's account guard), `page.ownAnswer.svelte.test.ts` (the page queues once on
an anonymous form and never on a named one; draws the copy back), `auth.formDraftCopies.test.ts` (the
sign-out erase), `accountLocalKeys.guard.test.ts`.

## The reading owed (dev, next pre-release)

Not verifiable in CI: it needs two devices of one account. On dev, with a test account signed in on
two devices: (1) answer an anonymous single-answer form on device A; (2) "Mes notes" shows the message
"Ta reponse au formulaire anonyme ..." with the answered lines, on A and on B; (3) reopen the form on A
and on B: "Vous avez deja repondu" with the copy drawn under it (on B only once the message has synced);
(4) answer with the app offline or "Mes notes" never opened: the answer is accepted, the copy appears
in "Mes notes" once the device is back online; (5) sign out and in as another account: no copy, no row
(`CanariDBFormAnswerCopies_*` absent from IndexedDB for the first account).
