## P2 - Turn on sending the group invitation with the group change, one stable after the server accepts it

target: 1.12.7

The server accepts a foreground Add's `welcome` inside `POST mls/commit` since the stable that carries the change of [the foreground Add](../services/chat-delivery-mls-background-welcome.md#the-foreground-add-rides-the-same-door-1126) (`1.12.6`). The client has the inline send built and OFF (`INLINE_WELCOME_ENABLED` in `frontend/src/lib/mls-client/commitSubmission.ts`), because store builds reach users before the estate serves the same release and an old server answers an untyped 400 to the field, which the client reads as a definitive refusal.

**Build:** flip `INLINE_WELCOME_ENABLED` to `true` in the first pre-release AFTER that stable shipped (`gh release list`), then delete this entry. `commitSubmission.rollout.test.ts` refuses the flip while the server change's fragment still sits in `changelog.d/` (it must have been folded into `CHANGELOG.md` by a stable's bump). Before flipping, read the foreground Add on dev once: the commit body carries `welcome`, one Welcome row, and the later `POST mls/welcome` answers from that row.

**Then:** the separate `POST mls/welcome` after an inline Welcome stays (it carries the delivery answer that announces the join push, and a bulk Add still needs it); its legacy entry is [legacy-compatibility](../legacy-compatibility.md#the-separate-welcome-request-of-a-foreground-add-removal-condition).
