# A forwarded message says so (2026-12-24)

User report: a forwarded message looked like one the sender had typed. It now carries a caption above
the bubble, drawn like the reply caption ("A répondu à ...") with the same inset, size and muted colour.

## The marker travels inside the encrypted payload

Charter [principle 1](../../principes.md): the server learns nothing new. The marker is a field of the
plaintext `AppMessage` (`libs/proto/canari.proto`), sealed by MLS (or the channel key) like the text:

- `TextMsg.forwarded = 2` (bool), written by `mkText(content, true)`;
- `MediaMsg.forwarded = 21` (bool), written by `forwardedMediaMsg`.

It is additive: written ONLY when true, so an ordinary message encodes byte for byte as before. An older
client ignores the field and shows the text without the label (softer than the promise, never broken);
a payload written before the field reads as an ordinary message. No server column, no clear flag. A
reply is never a forward (a forward drops the quote), so `ReplyMsg` carries no field.

## Where it is kept

`forwardMessage` (`useMessaging.svelte.ts`) passes `{ forwarded: true }` to `sendChatMessage` for a text
and builds the media frame and echo with the flag. From there the flag follows the message wherever its
body goes, so a retry, a restart or an offline send keeps the label:

- `OutboxEntry.forwarded` (`db/types.ts`), encrypted at rest in the sensitive payload (`outboxCodec.ts`),
  re-encoded by `buildOutboxProto` and read back by the native mirror adoption (`outboxMirror.ts`);
- `UnsentSalonText.forwarded` (the salon ledger) and `salonTextPayload`;
- the stored envelope: `TextEnvelope.forwarded` / `MediaEnvelope.forwarded` (only a literal `true` is read),
  filled from the wire by `appMsgToEnvelope`.

## The caption

`utils/chat/forwardedCaption.ts`, drawn by `MessageBubble.svelte` above the bubble (and above a quote):
own forward "Tu as transféré un message"; a group's first bubble, whose header already names the sender,
"Message transféré"; otherwise "{name} a transféré un message" (Messenger's wording). Strings
`msg_forwarded_caption_*` in `fr.json` and `en.json`. A deleted message shows no caption.

Tests: `proto/forwardedMarker.test.ts`, `MessageBubble.forwarded.svelte.test.ts`,
`forwardedCaption.test.ts`, `useMessaging.forwardMarker.svelte.test.ts`.
