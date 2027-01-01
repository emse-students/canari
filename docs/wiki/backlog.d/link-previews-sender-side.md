## P2 - a link preview is fetched once by the sender and travels in the encrypted message

target: 1.12.6

Today every reader asks `security.controller.ts` for a preview, so the server learns who displayed which link. Owner, 2026-12-30 ([decision](../decisions/2026-12-30/owner-server-sees-less.md), item 3), the Signal model.

**Mechanism decided.** The SENDER's device asks the server relay once, when composing the message (the server still fetches the page for it, since the web cannot), and the result (title, description, small image bytes) is carried INSIDE the encrypted `TextMsg` as a new optional field. A reader fetches nothing and renders what the message carries; a message without it shows no card. The relay route stays only for that single sender-side call and drops its logging of the address. Salons carry it in the Graine plaintext the same way.

**Done when** displaying a message makes no preview request, the proto field is added (receivers of older builds ignore it), a test pins that a reader's render touches no network, and the user-guide page loses the "preview" line.
