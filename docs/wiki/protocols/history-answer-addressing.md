# Addressing a history answer to the device that asked - step A (2026-10-22)

**Status: step A SHIPPED (#2270, in every stable since `v1.5.0`), owed a rig reading; option B, the
answer SEALED to the asker, is built (draft pull request, [below](#sealing-the-answer-to-the-asker---option-b-2026-11-17)).** It is step A of the P1 "a new member of a
group conversation receives its whole past". The decision, step C and its numbers are in
[history-reconciliation](history-reconciliation.md#a-new-member-receives-nothing-from-before-their-arrival-decided-by-the-user-2026-10-21).
The design was reviewed on 2026-10-22 (verdict REVISE, direction kept: address first, seal later).
Building it changed three of its rules, and each change is stated where the rule is, with why.

## Why answers are addressed

A history answer is an MLS application message, so every member of the conversation receives it,
whoever it is meant for. Step C filtered the inviter's PUSH for the invitee. The answers to a request
could not be filtered that way: the diff (`sendHistoryBundleForIds`) and the scrollback
(`sendHistoryRangeBundle`) answer one device, often a new device of a founding member, which is
entitled to everything since that member arrived, while another member of the same conversation
may be entitled to less. **No single filter fits every reader of a broadcast, so the answer is
addressed to the device that asked and filtered for that device alone.**

The push is addressed the same way (rule 1): `handleWelcomeRequest` also pushes to a new device of
a member of any age, and that push is filtered for its own reader like every other answer.

## The rules, as built

1. **Every history answer is addressed** - the diff, the scrollback AND the push.
   `sendBundleChunks` sends with `recipientDevices = [to]` (`addressedHistoryAnswer`), `to` being the
   asking device's `userId:deviceId`. *Changed from the review, which kept the push a broadcast -
   see above, for consistency.* **An ask that carries no `requestId` is refused where it is parsed**
   (`historyAskId`, `systemMessageHandler.ts`, D211, 2026-11-12): every build since step A mints one
   and the floor is past it, so such an ask is malformed. Nothing is stored and nothing is answered -
   the asker could not accept the answer (rule 5), and the generation it would cost is skipped by
   every other member for nothing. Every answer names its ask by TYPE (`BundleAnswer`: a `requestId`,
   or `join` on the push), so no answer to an id-less ask can be built.
   **The broadcast branch of the `history_bundle` receiver is NOT a shim and stays:** a current build
   still broadcasts the state-only frame when the windows cannot be read (`sendStateOnly(..., false)`
   in `groupActions.ts`), and the stream walk drops what falls in the reader's own windows with the
   same `dropOwnExcludedMessages`. It goes only once that sender no longer broadcasts.
2. **The answer is filtered for its ONE reader** (`readerHistorySelection`). The windows are the
   reader's own `withheld` ones (gaps plus the span before their arrival), no longer the union of
   every member's. That has a second effect: a new device of a continuous member now restores the
   messages sent while ANOTHER member was out, which the union withheld from it (the cost
   [history-reconciliation](history-reconciliation.md#a-remove-holds-against-a-later-re-add---the-answering-peer-withholds-the-window-decided-by-the-user-2026-10-14)
   quantified).
   - **When the server does not name the reader** (`?for=` is answered only for a person with a
     device added since the caller arrived), the filter is the union of every member's gaps plus the
     ANSWERER's own `withheld` windows. That is a superset of the reader's windows, by the server's
     own rule: a reader it does not name has every device row older than the caller's arrival, so
     the reader arrived first and their before-arrival span is inside the caller's; and the reader's
     gaps are in the union. It costs the reader whatever the answerer was handed before its own
     arrival, which an honest answerer does not hold anyway. An answerer the server does not count
     sends nothing.
   - **A server that predates addressed answers** (the exclusions route answers no
     `addressedAnswers: true`) gets today's broadcast: the union, plus the invitee's span on a push.
     The behaviour of step C then stands, and it accuses once per session at error
     ([legacy-compatibility](../legacy-compatibility.md)).
3. **chat-delivery accepts an addressed frame on a conversation group** where it refused one
   outright, under two conditions (`assertConversationAddressable`):
   - the frame is TRANSPORT (`durable: false`). Every history answer is, so it reaches only devices
     online now and never enters the history stream;
   - **every addressed member device declared, on its live socket, that it applies rule 5** (rule 6).
   Otherwise `400 { error: 'addressed_unsupported', devices }`. Key groups are unchanged.
   The refusal's log line names the cause PER DEVICE (2026-11-13): `offline` (no presence key - the
   usual one, a newcomer's phone when its Welcome is delivered, backlog (entry deleted 2026-11-18, every half read))
   or `did-not-declare` (online, a live session without the capability). The Lua check returns `2` for
   the first and `0` for the second (`addressabilityOf`), so nothing reads Redis a second time to
   classify it; the behaviour is the same for both.
   **The inviter's join push does not learn that refusal by failing (2026-11-15).** The one addressed
   send nobody asked for is the join push that follows every delivered Welcome (`joinPush.ts`); every
   other addressed answer replies to an ask, whose asker was online to make it. On dev, one group
   creation cost nine `400 addressed_unsupported` (measured below). **Decided: the Welcome's answer carries the
   verdict** - `POST /api/mls/welcome` answers `{ status: 'queued', addressability }`, read by the SAME
   script in check-only mode (`MessagingService.welcomeAnswer`), and the join push sends nothing to a
   device answered `offline` or `undeclared` (still counted at warn, `[JOIN_PUSH] NOT DELIVERED`). Why
   this and not the two alternatives:
   - **The client holds no per-device presence or capability.** `presenceStore` polls per USER, every
     10 s, and nothing hands a client the capabilities another device declared; teaching it would be a
     second copy of a fact only chat-delivery reads (`addressing:sessions:*`), with its own staleness.
   - **A batch answer with a typed "unaddressable" outcome** would still MAKE the request, and a
     refusal of an expected case renamed is the demotion the noise rule forbids.
   - **The Welcome is a request the inviter makes anyway**, one per admitted device, already answered
     `201`, and chat-delivery is where presence and capability are known: the fact rides an answer that
     exists. No new route, no new round trip.

   **The race, and why it stays explainable.** The verdict is read when the Welcome is answered; the
   push leaves later (the pushes run one at a time, each decrypting the store). A device that DISCONNECTS
   in between is still refused at the send - the send's check is unchanged and stays the authority, the
   refusal stays a `400`, and the inviter's warn line names it (`addressable when its Welcome was
   answered, gone since`). A device that CONNECTS in between - answered `offline` (or `undeclared`) when
   its Welcome was answered, online before its turn in the one-at-a-time queue - is skipped, and
   **nothing recovers it today**: the newcomer asking for the register on its own reconciliation is
   DESIGNED BUT NOT BUILT (backlog (entry deleted 2026-11-18, every half read),
   target `1.10.0`), so until it ships such a device gets no register, exactly like a newcomer offline
   at the push. A server that predates the field answers without it (`null` on the client): the push
   is sent and the send decides, as before. A verdict the server could not read is said at error there
   and left out, with the same effect.

   **What the nine `400`s were** (read 2026-11-15, `1.6.12-alpha.2` on dev, by `bun archive/notif17b.mjs`
   with a second CDP client recording `Network` on the inviting web seat - request shape and response
   body only, no ciphertext kept; the capture is rig-local). The seat minted a group and added a second
   account. **Nine `POST /api/mls/send` answered `400`, every one with the same body:
   `{"error":"addressed_unsupported","message":"the addressed device(s) did not declare addressed-history-1","devices":[<one device>]}`**;
   nothing else on `/api/mls/` answered an error.
   - **All nine were one-device addressed answers** - `silent: true`, `durable: false`,
     `recipientDevices` of exactly ONE device. Not a Welcome, not a commit (the `silent: false,
     durable: true`, no-recipients frame, answered `201` after each admission), not an application
     message (`201`). Each was followed within 100 ms by `[HISTORY_BUNDLE] <device> cannot be
     addressed ... pushing it nothing`: the sender learned the refusal from the `400`.
   - **Where they came from.** `[COMMIT] ... admits 1 device(s) at epoch 1` admitted the inviter's OWN
     second, stale web device: the first `400`. `[COMMIT] ... admits 10 device(s) at epoch 2` admitted
     the other account's ten enrolled devices: eight more, its stale rig devices. The other two of the
     ten, the phone and one live web device, were answered `201` (an empty bundle, and a one-message
     bundle).
   - **Why refused:** the refused devices are enrolled and not connected, so `offline`, not an older
     build; the body does not say which, the server's `per device:` line does.
   - **The roster of stale devices is a separate question** (a device that never signs in again stays
     enrolled), the device lifecycle; this fix only stops pushing to them.

   The same cause gave GRP-3's seven `400`s ([findings](../cross-client-harness-findings.md)).
4. **The server marks an addressed row.** `queued_message.addressed` (migration `035`, which sets a
   `lock_timeout` so it fails rather than queue every send behind a long transaction), set when the
   send was addressed ON A CONVERSATION - the flag is what rule 5 and the gateway's edge filter (rule
   6) act on, and a key-group seed answer is held to neither. The live frame carries it
   (`chat:messages`, and the gateway forwards it), and so does the pull. It never enters the shared
   history stream (already the rule).
5. **The receiver accepts an addressed frame only as the answer to its own question**
   (`historyAddressing.ts`). On a conversation, a frame delivered `addressed` is applied only if all
   of these hold; otherwise it is not rendered and not stored, it is logged at **error**
   (`[HISTORY_ADDRESSED] REFUSED`, the group, the verified sender, the content kind, the clause), and
   it is ACKed so the row does not loop:
   - **It is a `history_bundle`.** No other content may be addressed on a conversation
     (`setupMessageHandler`, before any dispatch).
   - **It is SOLICITED.** Every ask (`history_digest`, `history_pull`, `history_range`) carries a fresh
     `requestId`, kept in memory with the bound it states; the answer echoes it. The push is
     solicited by the receiver's own admission: processing a Welcome for the group records a `join`
     ask. **An ask takes at most TWO answering devices** (`MAX_ANSWERERS_PER_ASK`): the rendezvous
     elects one responder, and a re-election over a stored probe can hand the same ask to one more,
     whose answer is held to the same bound and only adds - so it is taken, not refused. Each closes
     the ask for itself with its chunk marked `last`; once both have, the ask is gone, and a third
     device is refused at error, because nothing honest produces one. *Changed twice by the #2270
     reviews: the first build consumed the ask on the FIRST answerer and dropped the second one's
     content at error; the second let any number of answerers in.* **One device answers one ask
     once (2026-11-24):** the answerer's rendezvous (`historyDigestRendezvous.ts`, `noteProbeReceived`)
     hands a probe to ONE waiting election, the oldest; it used to wake every election waiting for the
     same asker, so a device elected twice answered the same `requestId` twice, and the asker took
     the first copy and refused the second here (four conversations of a new web device on prod
     `1.7.3`, every refused frame the same size as the answer just ingested - nothing was lost). Its
     sibling had the same effect: a digest nobody waited for was the late half of an exchange this
     device opened, answered by the late path (`takeDigestSolicitation`) AND stored, so a later
     election for the same asker consumed it again; `noteProbeReceived` now claims the solicitation
     in the same step and never stores that digest. Probes nobody waits for are a FIFO per asker,
     like the waiters (one slot dropped the older of two). A refusal here is logged at error BY
     NAME, classified where it is decided (`AskRefusal` in `historyAddressing.ts`:
     `no-open-ask`, `ask-already-closed` (a late or redelivered copy), `answered-already` - the same answerer's second copy -, `not-the-inviter`,
     `answerers-full`; plus `not-addressed-to-us`, `no-sending-device`, `names-no-ask` and
     `kind-mismatch` from the envelope), so the next such line says which cause it is. An answerer still on `1.7.3` or older keeps answering twice, so one
     `answered-already` ERROR per late chunk is expected until it updates - the rollout tail, dated in
     [legacy-compatibility](../legacy-compatibility.md). **The answerer is the device MLS
     verified**: the decrypt compares the envelope's sending device with the credential and refuses
     a disagreement (`verifiedSender`), which it can do only when the envelope names one - so an
     addressed answer naming none is refused. chat-delivery has no device in its auth context (the
     token names a user), and binds the claim the only way it can: the route requires the caller as
     sender with a device, and refuses a device that is not an active member of the group for that
     authenticated user. When a last chunk was entirely withheld, no frame
     carries `last` and the ask stays open until newer asks push it out. A page
     reloaded between its ask and the answer refuses the answer (it holds no key to open it) - as
     `ask-no-longer-held`, said apart from a forgery, and it TAKES the inviter's push, whose
     admission is durable ([an answer outlives the page that asked](#an-answer-outlives-the-page-that-asked-2026-12-05))
     - and the comparison runs again on the next connection. *Changed from the review, which
     dropped open asks "at the next connection": a Welcome processed in the drain of a connection
     races that edge. The open asks are instead a bounded FIFO, 32 per conversation - state, never a
     clock, and a restarted page has asked nothing.*
   - **It is BOUNDED by the ask.** A pull's answer may carry only the ids it named, or ids inside
     the slices it named; a range answer only messages inside `[since, before)`; a digest answer
     only messages from `since` on; and every message no later than the ask plus the one-hour skew
     margin. A message outside is dropped and counted in the error line; the rest is applied.
   - **It may ADD messages and do nothing else.** A message the receiver already holds is not
     touched (no deletion, reaction, edit or tombstone merge), and the conversation's read
     watermarks, history floor and pins are not merged. The one exception is the `join` push: a
     device that was just admitted holds none of that state, and the push is how it gets the floor,
     the watermarks and the pins. A newly added message keeps the state it arrived with.
   On a key group the existing Graine rule is unchanged.
6. **The server refuses to address a device that does not apply rule 5.** *Changed from the review,
   which compared `key_package.deviceAppVersion` against a release and had a leader tab report its
   build.* The evidence is a CAPABILITY declared by the code that decrypts: the client opens its
   socket with `caps=addressed-history-1` (`gatewaySocketUrl`, the one builder both socket openers
   use). Since rule 3 makes an addressed conversation frame transport-only, its addressee is online
   by construction, and the live sessions are exactly the code that will read it.

   **The declaration is a CROSS-PROCESS fact** (`apps/chat-gateway/src/addressing.rs`). *Changed
   from the #2270 review: the first build aggregated the sessions inside one gateway process, so in a
   deploy overlap an old-build tab on one gateway and a new tab on another wrote competing presence
   values, and the device looked addressable.* Every write is one Lua script, validated before its
   first write so a failing one leaves nothing, and tested against the production Redis in CI
   (`redis_it`):
   - **one field per session** in the hash `addressing:sessions:{userId}:{deviceId}` (outside `user:*`,
     which the presence scans match), field `{process}:{connection}`, value the capability or `-`,
     written WITH its expiry in one command (`HSETEX`, the presence TTL), refreshed by its own session
     only. The expiry decides LIVENESS - how long a crashed process's field lingers - never safety:
     a lingering `-` only keeps the device unaddressable, a lingering declared field changes nothing;
   - **a retired session is recorded as LEFT** (`addressing:left:{userId}:{deviceId}`, for one TTL)
     before its field is removed. A field name is never reused, so it is the session's generation
     token: a refresh in flight when its session left writes nothing, and never resurrects it;
   - **the presence value `sessions-1`**, never written over an existing `true`. A gateway that
     predates this writes `true` and records no field, and a current one neither overwrites nor
     deletes that `true`, so it lasts exactly as long as the older gateway's session refreshes it -
     the only trace of a session whose declaration nobody can read;
   - **the presence goes with the LAST field**, asked of the shared hash inside the leave script:
     a session on another process keeps the device online, and a leave in flight cannot delete a
     presence that a later session wrote.

   chat-delivery addresses a device only when its presence value is `sessions-1` AND every field of
   its hash is the capability: ANY undeclared session of the device, on any process, refuses it. So:
   - a tab still open on an older build holds a session without the capability, and the device is
     refused while it does - no release number, no tab-reload protocol;
   - the native background paths never read an addressed frame: they skip every silent frame
     (Android `handleMlsFrame`, the iOS NSE), and nothing native drains the queue.

   **The check and the PUBLISH are one script** (`ADDRESSABLE_PUBLISH_LUA`, `addressing.ts`). The
   sender's check runs before the rows are written; the publish re-asks the same question in the
   same atomic step, so no session registered in between receives the frame. Refused there, the row
   stays queued and the refusal is logged at **error** (`ADDRESSED row NOT published`). *Added from
   the #2270 re-review.*

   **The PULL withholds it too.** The pending fetch carries the same `caps` the socket does, and a
   fetch that does not declare the capability is served no addressed row - filtered in the query,
   so the page and its cursor are untouched and the row waits for a session that can read it
   (`WITHHELD ... addressed row(s)`, info, once per change of that device's count). *Added from the #2270
   re-review: the queue pull is filtered like the realtime path.*

   **The gateway also filters at its EDGE** (`addressed_recipients`): the pub/sub loop hands an
   addressed frame only to the local sessions that declared the capability, and logs every one it
   withholds at **error** (`[PubSub] ADDRESSED frame NOT delivered`).

   The answerer then does not answer that device (`[HISTORY_BUNDLE] ... cannot be addressed`), and
   sends no broadcast in its place. The older device is served by older peers exactly as before.

## Why addressing was limited to key groups, and what rules 3-6 add

On a conversation, chat-delivery fans an application frame out to every device as ONE ciphertext,
so every member sees the same frames; that is why addressing was allowlisted to key groups. Rules 5
and 6 keep that property for everything a conversation shows: an addressed frame that is not a
solicited, bounded `history_bundle` is refused by every receiver that declares the capability, and
rule 6 addresses no receiver that does not.

## The ratchet cost of addressing

A non-recipient never sees an addressed frame, so the sender's generation moves ahead of what that
member last decrypted. OpenMLS derives forward on the next frame it does see, up to
`maximum_forward_distance` (2 000, `sender_ratchet_config` (2000, 2000)). Only CONSECUTIVE addressed
frames from one sender in one epoch count, because any frame the member does receive resets the
distance.

**One answer is not the unit; one Add is** (since #3185). The inviter's join push follows EVERY Welcome
the server stored (`joinPush.ts`), and the pushes run one after another, so one bulk Add of D devices
sends D pushes back to back, all in the epoch that Add opened, each addressed to one newcomer - and
every member, the other newcomers included, skips all of them. The distance a member must cross to
read the inviter's next frame in that epoch is the SUM, over the devices of that Add, of the frames
each push took:

- **1** frame, for every newcomer: since 2026-11-17 the push carries the conversation's state and no
  message ("What is NOT sealed", below), so a returning member no longer costs a chunk per 200
  entitled messages here. Those messages now come by the newcomer's own digest, answered by ONE
  elected responder with `ceil(entitled messages / 200)` addressed chunks plus one register frame -
  consecutive frames of THAT member, so the same sum bounds them, per ask rather than per Add.

**Nothing caps the devices of one Add** (`addMembersBulk` takes the whole list), so the bound is stated
here rather than enforced: the 2 000 is crossed by one Add of more than **2 000 devices** (about
1 000 people at two devices each), or by one answer to a returning member whose entitled store
exceeds **400 000 messages**. Past it, the members who skipped the run do not decrypt the
inviter's next frame of that epoch. A group conversation approaching either number is the moment to bound the Add in code (a cap on `inviteMembersToGroup`'s list, with
a test), not to raise `maximum_forward_distance`, whose 2 000 caps the keys a receiver derives.
Graine accepted the same bound
([channel-encryption §23](channel-encryption.md#23-a-seed-answer-goes-only-to-the-device-that-asked---fixed-2026-10-12)).
The durable rule that forbade addressing an application message is narrowed accordingly
([durable-rules](../durable-rules.md)).

## Sealing the answer to the asker - option B (2026-11-17)

**Status: BUILT for every answer that has an asker (#3775); the join push answers no ask and is not
sealed, so since 2026-11-17 it carries no message (draft pull request, below).** Addressing keeps an answer from every other member only as long as the server routes it
as told: the frame is still an MLS application message, encrypted under the group's epoch secret,
so a device the server hands it to by mistake (or on purpose) can read it. Option B removes that
trust in the server.

### The rules, as built

1. **Every ask carries its own key.** `history_digest`, `history_pull` (every frame of it) and
   `history_range` carry `answerKey`: the base64 public half of an X25519 pair minted for THAT ask
   (`mintHistoryAnswerKey`, `$lib/crypto/historySeal.ts`), inside the asker's MLS-signed frame - so
   the key is authenticated as the asking device's by the signature that authenticates the ask. The
   secret is kept beside the open ask (`noteHistoryAsk`, `historyAddressing.ts`), in memory only:
   there is nothing to store, rotate or back up, and a reloaded page, which opens no answer to an
   earlier page's ask (rule 5), holds none. See "The secret's lifetime" below for what overwrites it.
2. **An engine that cannot mint a key sends no ask** (`askKeyOrNothing`, at error). An ask without a
   key would invite the unsealed answer this device asked not to receive; the next reconciliation
   asks again, nothing retries.
3. **The answerer seals the CONTENT of an ADDRESSED answer to a keyed ask** (`sealedBundleFrame`,
   `groupActions.ts`). The frame keeps in clear only what routes it - `to`, `requestId`, `last` - and
   carries the rest (the messages, and the conversation state an answer restates) as `sealed`. The
   key is checked where the ask is parsed (`parseHistoryAnswerKey`: the base64 of 32 bytes), so a
   malformed one reaches no engine and the ask reads as one from an older build. An engine that
   cannot seal answers NOTHING (at error), never the content in clear. **A keyed ask is answered
   sealed or not at all** (review of #3775): when the server says it does not address history
   answers (`getAddressedAnswersSupported` false, rule 2's legacy broadcast), the answer to a keyed
   ask is NOTHING, logged at error (`[HISTORY_SEAL] ... answering nothing rather than unsealed to
   every member`). The key proves the asker seals, so it reached a build that addresses; taking the
   server's word that it cannot would let the server switch the seal off and hand the content to
   every member. Since the `1.7.0` floor no ask comes without a key: one that does is malformed and
   answered nothing at all.
4. **The receiver opens it with the ask's secret BEFORE rule 5 takes an answerer slot**
   (`systemMessageHandler.ts`, `answerSecretOf` then `takeAddressedAsk`): bytes that do not open
   consume no slot, so a member relaying garbage cannot crowd the honest answer out of the two an ask
   accepts. Bytes that do not open are refused at error and not ingested
   (`[HISTORY_ADDRESSED] REFUSED a sealed history_bundle ... does not open under our ask (<code>)`).
   OUR engine failing (code `contract`: a rejection that is no engine code, a broken bridge) is
   said apart, as a defect of this build (`[HISTORY_SEAL] OUR engine failed to open ...`); an
   opened plaintext that is no answer content is `malformed-content`, the answerer's fault.
   A sealed answer to an ask that carried no key (the join push) and a sealed BROADCAST are refused
   the same way: nothing honest produces either. Everything rule 5 says still holds on the opened
   content - the bound of the ask, add-only.
5. **The binding (AAD)** is `canari-history-answer-v1|<group>|<requestId>|<asker>|<answerer>`,
   identities lowered (`historySealAad`, the one builder both sides call). The answerer is its user
   AND device as `digestIdentity` spells them - the identity rule 5 counts answerers by - built on
   receipt from the MLS-verified sender and `senderDeviceId`, so a device id alone (which another
   user could carry) binds nothing. So a member that relays another's sealed answer inside its own
   MLS frame, or replays it into another ask or another conversation, hands over bytes that do not
   open.

### The secret's lifetime

The secret is OVERWRITTEN (`fill(0)`), not merely dropped, whenever its ask lets it go: closed by
its last answerer, replaced by a re-noted request id, evicted as the oldest open ask, or forgotten
with every ask on a session reset (`forgetHistoryAsks`, which also re-arms the once-per-session
`[LEGACY]` notice). The receiver opens with a COPY (`answerSecretOf`), wiped when the open returns,
so closing the ask mid-open cannot pull the bytes from under it. On the engine side, `mls-core`
holds the minted secret in `Zeroizing`. On the web, the WASM `open_history_answer` takes the secret
OWNED (`open_history_answer_owned`), so its copy in linear memory is zeroized on return.

**On the phones the secret crosses the Tauri bridge as base64, and the JS half of that cannot be
wiped.** The residue, exactly (`tauriHistorySealEngine.ts`):

- **minting** returns it once as a base64 string inside the IPC response, decoded at once into the
  `Uint8Array` the ask keeps (and wipes); the response string and its JSON are not overwritable;
- **every open** builds a fresh base64 string of it (`toBase64(secret)`) and serialises it into the
  invoke's JSON payload - one more unwipeable string, and payload buffer, per answer frame received.

Those strings are garbage like any other and are collected, never overwritten: a memory dump of the
webview taken before collection can hold the secret of an ask that is still open or recently closed.
On the native side nothing is left behind: `open_history_answer` (`src-tauri`) wraps the argument
in `Zeroizing` before parsing anything, so an argument error returning early zeroizes it too, then
MOVES its buffer into `open_history_answer_with_b64_secret` (`mls-core`), which holds the string and
the decoded bytes in `Zeroizing` so neither outlives the call. **Not built: keeping the secret native
behind a handle**, which would leave no JS copy at all - it needs a native store of open asks' secrets
released by the webview's own close, eviction and forget, and released somehow when the webview
reloads without saying so (a reloaded page holds no ask, rule 5); that lifecycle is a change of its
own, weighed against a LOW finding (review of #3775, 2026-11-17).

### What members still see

The seal hides the CONTENT from a device the server misroutes the frame to. It does not hide that an
exchange took place. Every member that receives the frame, or the ask, still reads: the ask itself
(its `requestId`, its kind, its bounds - `since`, `before`, `limit` or the ids it pulls - and the
public `answerKey`), and on the answer `to`, `requestId`, `last` and the LENGTH of `sealed` (so,
roughly, how much was answered). Addressing keeps all of it from the members the server routes
correctly; nothing here hides it from one it misroutes to.

### The crypto

HPKE (RFC 9180, base mode) with DHKEM(X25519, HKDF-SHA256), HKDF-SHA256, AES-128-GCM - the HPKE half
of the ciphersuite every Canari group already uses (`MLS_128_DHKEMX25519_AES128GCM_SHA256_Ed25519`),
through the same `openmls_rust_crypto` provider. `mls-core/src/history_seal.rs` is the one
implementation: the WASM exports on the web (`wasmHistorySealEngine`), Tauri commands on the phones
(`tauriHistorySealEngine`, every value one base64 string across the bridge, sealed and opened off the
main thread). The HPKE `info` is `canari history answer v1`, which no MLS structure uses. The framing is
`0x01 || kem_output (32) || ciphertext`; every chunk encapsulates afresh, so two chunks share no key
material. No new primitive and no new dependency.

### Mixed versions

| Asker | Answerer | What happens |
| --- | --- | --- |
| seals (this build) | seals | sealed, opened |
| seals | anything unsealed | **refused** at error (`REFUSED an unsealed history_bundle`), nothing of it ingested |
| no key | seals | the ask is malformed and answered nothing, like an ask with no `requestId` (D211), said at error |

Every build at the floor (`1.7.0`) seals, so the two `[LEGACY]` halves that accepted an older build
- an unsealed answer to a keyed ask, and an ask with no key answered in clear - are gone
([legacy-compatibility](../legacy-compatibility.md#entries-170-retires-the-floor-raise-of-both-estates-once-both-stores-serve-170)). The answerer seals or sends nothing: a server that would
broadcast the answer is answered with nothing (`[HISTORY_SEAL]`).

### What is NOT sealed: the inviter's join push - so it carries no message (2026-11-17)

The push is solicited by the newcomer's own admission, not by an ask, so no key of the newcomer's
reaches the inviter: it stays addressed and unsealed. **What that left exposed to a server that
misroutes it**: a first-time newcomer was pushed only what was sent since the Add, which every member
holds; a RETURNING member was pushed what they are entitled to since their first arrival, which a
member admitted after that arrival is not. That second case was the residual, and it is closed by
taking the messages OUT of the push (draft pull request): `sendFullHistoryBundle` sends one frame
with the conversation's state (read marks, floor, pins, nickname register) and `messages: []`, and
never reads the store. The state is the conversation's, every member holds it. The messages reach the
newcomer by its own reconciliation - a keyed digest, sealed by rule 3 - which now runs at every
Welcome that INSTALLED the group (`sessionAuth.ts`, `onWelcomeProcessed`: the call was inside a
branch that the Welcome handler's own row made dead in the ordinary case, so a fresh join used to
wait for the next connection to compare). Two keys to seal the push itself were considered and
rejected:

- **the KeyPackage's init key** - its secret is deleted once the Welcome is processed;
- **the newcomer's MLS leaf encryption key** - the secret is openmls's to manage (read from its
  storage by an internal type), and it rotates on the newcomer's first commit, which can land before
  the push: a key that may be gone when the answer arrives is not one an answer can be sealed to.

**Mixed versions.** A newcomer on an older build reconciles at its next connection (its
fresh-join trigger is the dead one), so from a new inviter it receives the state at once and the
messages on that connection - only a RETURNING member has any to receive, a first-time one is
entitled to what was sent since the Add. An older inviter still pushes the messages, unsealed, as
before; a new newcomer takes them (rule 5, the join ask) and asks for the rest anyway.

### The newcomer asks for its register (2026-11-17)

The push is addressed and transport-only: a newcomer whose device is not connected when its Welcome
is delivered - the usual phone in a pocket - is pushed nothing, not even the state, and nothing
retried (backlog (entry deleted 2026-11-18, every half read)). So the newcomer
ASKS, on facts it holds durably:

1. **Owed from the admission.** Processing a Welcome into a conversation group (not a key group)
   writes a per-account entry for it (`registerOwed.ts`, `ACCOUNT_KEY.registerOwed`, a 256-entry FIFO
   in `localStorage`), beside the in-memory join ask (`setupMessageHandler.ts`). Durable because the
   question outlives the page: a reload between the Welcome and the answer still asks.
2. **Owed from a background join too (review of #3777, P2-a).** The Android push service installs a
   Welcome into `mls.bin` with no page running (`process_welcome_background_with_key`); the page
   later sees that Welcome redelivered for a group it holds, which the Welcome handler treats as
   idempotent - so the admission's notes were never written. The native join now notes every group
   it installs in `background_joins.json` (written before the `mls.bin` write, so no join goes
   unnoted; it leaves with `mls.bin`), and the app takes and clears that ledger once per start,
   before the drain (`take_background_joins`, `backgroundJoins.ts`). Each conversation it names is
   believed only when the state just loaded holds the group - the ledger is a claim, the tree is the
   fact - and is then owed its register; its redelivered Welcome is taken, once, as the admission it
   was (the inviter's push solicited, the fresh join announced). This is a FACT written by the code
   that joined; "held, no row, Welcome in hand" was the alternative, and it is a guess (a row can be
   missing for other reasons).

   **A note the page installed over is forgotten (review of #3777, P2-2).** The note is written
   before the `mls.bin` write. When that write is REFUSED (the page changed the bytes since the
   engine loaded them - possibly by installing the same Welcome, its forget having run while the
   ledger was still empty), the engine takes back the note it inserted itself, and only that one
   (`unnote_refused_background_join`). When the write LANDS and the page's own persist later erases
   it, the page installs the same Welcome itself and takes the register.
   Left in the ledger, the note would make the next start find the group held and owe its register
   again - and this device, a holder, would DECLINE newcomers, possibly the last device one of them
   waits on. So for that second case - the only one the page can see - its own install
   (`handleWelcome`) forgets the group in the ledger (`forget_background_join`). Chosen over a durable "register taken" set because it removes the
   stale claim where it lives rather than keeping a second, ever-growing fact to overrule it; the
   residue is a kill between the install and that call, before the install is persisted - which
   loses the install itself.

   **Late on a warm resume, never lost.** The ledger is taken at a cold start only: a background
   join made while the app's process stayed alive in the background is owed its register at the
   next cold start, not at the resume.
3. **Asked by the reconciliation it already runs.** While the entry still asks, `sendHistoryProbe`
   sends the DIGEST (never the state key, whose match is answered by silence) with `register: true`,
   and the ask this device keeps says `register` too (`noteHistoryAsk`). Like every ask, it carries
   a key.
4. **Answered first by the elected responder.** `answerHistoryDigest`, seeing `register`, sends ONE
   frame before the diff (`sendRegisterAnswer`): addressed to the asker alone, SEALED to its ask, no
   message, not closing the ask (the diff's last chunk does). Its content is the NICKNAME REGISTER and
   `register: true` - or, from a device that never took its own register, `register: 'none'`, a typed
   DECLINE: it holds none to restate, and an empty register would end the asker's entry on nothing.
   A device that withholds history from the asker (an unvouched device, `historyWithheld.ts`)
   declines it too, typed `register: 'withheld'`: the verdict and nothing else, so the asker ends on
   a cause it can name rather than on a silence it would read as a defect (review of #3837). Only a
   RECORD on the asker says `'withheld'`: a conversation whose history is SEALED (fail-closed and
   permanent, nothing about the asker) answers `'none'`, since `'withheld'` tells the asker a member's
   Add reopens it, and no Add reopens a seal (re-review of #3837). Undecided device events send
   nothing - they say nothing about the asker.
   Never broadcast (a server that does not address gets no register), nothing sent when the engine
   cannot seal. A register ask with no key is malformed like any
   keyless ask since the `1.7.0` floor: it is dropped whole, said at error - neither state nor diff.
5. **Taken only from what opened under the ask.** The receiver takes the nicknames - under
   `mergeBundleNicknames`' limits (unverified, current members only) - from an answer only when its
   ask said `register` AND the SEALED content says `register: true`. The flag is never in the clear
   routing: one a relaying server could set would turn an ordinary answer into one the reader takes
   state from. An unsealed answer to a keyed ask is refused whole at error; an unsealed frame saying `register` on
   the join push is taken as an ordinary push and said at error.
   A message riding a register answer or a decline is dropped (at error).
6. **Ended by the first state TAKEN** - a register answer, or the inviter's join push - and only when
   every merge had its input (`stateTaken` in `systemMessageHandler.ts`): a push finding no
   conversation row, a save refused, or a register with no roster to check its nicknames against took
   nothing, so the entry stays (said at warn) and the next reconciliation asks again.

**Two questions, two durable facts (review of #3777, P2-b).** "Was a register ever taken here?" is
the entry's EXISTENCE (`registerNeverTaken`), and it ends only when one is taken: the responder reads
it to decide between answering and declining. "Do I still ask?" is the entry's `asking` field
(`isRegisterOwed`), which ends on a proof that asking is useless. They used to be one marker, and two
newcomers - or one person's phone and laptop, each elected for the other's ask - each refused, the
bound dropped both markers, and both then answered later newcomers with an empty register.

**It terminates on proofs, never a clock.** The asking ends when either holds:

- **`REGISTER_ASKS_MAX` (5) counted asks.** Every register ask that leaves is counted
  (`noteRegisterAsked`); the FIRST decline from each device gives one ask back
  (`noteRegisterDeclined`), and any later decline from that device is counted like silence (review
  of #3777, P2-1: giving back on every decline let a device declining at each election - or a hostile
  member - keep the count at zero, and two answerers of one ask erase an earlier silent ask). So at
  most `REGISTER_ASKS_MAX` asks plus one per distinct declining device (an MLS-verified member) ever
  leave, whoever is online. The bound is checked before the next ask (`endSpentRegisterAsks`), so a
  decline that came back meanwhile is already counted out. Counted at the ask, because silence is an
  answer: no answer-side count moves when nothing comes back. A device of this account is treated
  like any other device. Every build at the floor (`1.7.0`) answers or declines `register`, so
  reaching the bound means a defect or a server that cannot address - each worth a reader, so its
  end is said at ERROR, naming them. An asker some device declined as WITHHOLDING is unvouched, a
  normal state: its end is said at info, naming it, and a member's Add of it - the vouch - arrives
  as a Welcome, which re-opens the entry from zero
  ([legacy-compatibility](../legacy-compatibility.md#entries-170-retires-the-floor-raise-of-both-estates-once-both-stores-serve-170)).
- **Every other device of the tree DECLINED.** The decliners are kept in the entry; once they cover
  every leaf of the group but this one (`getGroupMemberIdentities`), nobody holds a register to give.

Asks leave on state edges - every connection, every Welcome that INSTALLED the group, a member coming
back - so no ask repeats without one.

**What is still lost, honestly.** A conversation in which NO device holds a register - every member
admitted offline, the inviter's push lost to each, and the inviter gone or itself never having taken
one - never gets the nicknames set before those admissions: nobody can give them, and the asking ends
on the declines. A group whose only holders are offline at every election while other devices decline is asked `REGISTER_ASKS_MAX` plus one per other
device times, and then not again until a re-admission. A FIFO-evicted entry (more than 256 conversations owed at
once) answers as a holder would. Each is said where it ends (the spent bound at error).

**The register answer carries the nickname register and nothing else (decided 2026-11-17).** The
ask's key rides the ask, so ANY member of the group can seal an answer to it, and the receiver does
not track which member the election chose. Two ways out were weighed: accept a register answer only
from the elected answerer, or keep what can do lasting harm out of it. The second was taken, because
the first would need the receiver to re-run the election on a roster it may not hold yet (it has just
joined), and a floor or read marks taken from a forged answer would hide history from the device for
good. The nicknames are bounded by the merge (unverified, current members only, dated within the
bundle's server time), so a forged register can at worst mislabel. **It is NOT corrected by a later
one:** the first register taken ends the entry, so this device asks no more, and from then on it
answers newcomers as a holder - passing on the forged (or an empty) register it took. A nickname set
live afterwards, by its `nickname` frame, does overrule it.
The pins, the floor and the read marks ride only the inviter's join push, which is taken only from a
device of the user the Welcome came from (review of #3777, P2-c): the join ask records that user
(`noteJoinSolicited`) and `takeAddressedAsk` refuses any other member's device for it, whatever slot
is free. That user is the delivery envelope's word, as the routing of every addressed answer is.

**An addressed answer from a SIBLING device of the asker's own user may restate the asker's OWN read marks (2026-12-30).** When those marks were among the lost frames, the repaired conversation otherwise turned unread: an addressed answer is add-only, so its state was never merged. The relayer is MLS-verified as the asker's user, so only that user's entries are taken (stamped and server clock), each bounded by the bundle's server time like `boundedServerMarks` (`ownReadMarksOf`); other members' marks and the floor stay refused. Pinned by `systemMessageHandler.bundleAddressing.test.ts`.

**A newcomer the push never reached does not learn the floor - and that is not noise today.** The
floor rides only the push, so such a newcomer states its `since` from a floor of zero. Nothing moves
the floor yet (`historyWindow.ts`: it ships worth zero, no member prunes inside the five-year
window), so every member's floor is zero too and `coverageFallsShort` compares the same windows it
always did. The day something moves the floor, it owes the newcomer the floor through an answer it
can trust, or a member's `coveredFrom` above the newcomer's `since` starts a walk for a past the floor
says is gone.

**Only a Welcome that installed the group asks at once.** The fresh-join reconciliation runs in
`sessionAuth`'s `onWelcomeProcessed` callback, told by the drain whether the handler INSTALLED the
group (`noteWelcomeInstalled`) - or, for a background join, took its first redelivery as the
admission. The mark is keyed by the envelope's group id - the one the drain reads it by, so a
Welcome delivered without one leaves none - and read ONCE per Welcome, on success and on a handler
that threw alike. A
redelivered Welcome of a group already held joins nothing and asks nothing.

**The ask of a pre-`1.7.0` client, pinned without one (2026-11-22, `1.7.3-alpha.6`).** No `1.6.x` build can be installed
beside a pre-release to send the real frame, so `systemMessageHandler.askId.test.ts` feeds the handler the frame that
`sendHistoryDigest` produced as tagged `v1.6.12` - `{ from, digest, since, requestId }`, no `answerKey` field at all -
twice from one sender: one `HISTORY_DIGEST` keyless line, nothing pulled, answered or stored. The live read stays
impossible until a `1.6.x` client can be installed.

**Open measurement:** the floor is enforced in the client only, so a build below `1.7.0` that has not met the gate can still
send a keyless ask and the frame carries no build to name. How many senders are still below the floor is not measured; that
count decides when the `history-ask-without-answer-key` line can go.

### What proves the register ask and the state-only push

- `registerOwed.test.ts` - the entry: durable, per account, bounded FIFO, an unreadable list reads
  as nothing owed at error, clearing what is not owed says nothing; the asks counted across a reload,
  the bound ending the asking at warn while the register stays never-taken, a decline giving its ask
  back, every other device declining ending the asking, a re-admission asking from zero.
- `registerOwed.test.ts` (P2-1) - a device declining at every election spends the bound like
  silence; two declines on every ask give back at most one ask per device.
- `backgroundJoins.test.ts` (P2-2), `setupMessageHandler.test.ts`, `mobile/background.rs`
  (`a_note_the_page_installed_over_is_forgotten`) - the page's own install forgets the group's
  background note, so the next start does not owe a register the page took; a Welcome with no
  envelope group id leaves no install mark.
- `backgroundJoins.test.ts`, `mobile/background.rs` (`a_background_join_is_noted_and_taken_once`,
  `a_welcome_that_does_not_install_notes_nothing`, `a_full_background_join_ledger_keeps_what_it_holds`):
  a background join is noted and taken once, a refused one not at all; a group the loaded state does
  not hold, or a key group, owes nothing.
- `setupMessageHandler.test.ts` - a processed Welcome makes a conversation group owe its register,
  a key group none; a fresh install is told to the announcement, a redelivery is not; the first
  redelivery of a background-joined group is its admission, the second is not.
- `BaseMlsService.welcomeBuffer.test.ts` - the announcement says `installed` for the Welcome that
  installed the group, not for its redelivery, nor after a handler that threw.
- `historyAddressing.test.ts`, `systemMessageHandler.bundleAddressing.test.ts` - the join push is
  taken only from a device of the user the Welcome came from.
- `groupActions.historyProbe.test.ts` - an owed register sends the digest with `register` whatever
  the store holds, and keeps the ask with it; none once cleared; another account's entry asks nothing;
  each ask that left is counted, one that did not leave is not, one a decline gave back is not spent.
- `systemMessageHandler.lateDigest.test.ts` - the digest handler carries `register` to the answer.
- `historyDiffAnswer.register.test.ts` - the register frame leaves BEFORE the diff, sealed and bound
  to this answerer; none for an ordinary digest; a keyless register ask gets no state, at error.
- `groupActions.registerAnswer.test.ts` - one frame, addressed, its clear routing only `to`,
  `requestId`, `sealed`; its content the nickname register and no message, no floor, pin or read
  mark even when the store holds them; never broadcast, withheld from an unvouched device, nothing
  when the engine cannot seal; a sealed `register: 'none'` from a device that never took its own,
  asking or not.
- `systemMessageHandler.nickname.test.ts` - the register is taken from a sealed register answer and
  the entry ended; no message from it; no state from an answer to a non-register digest, nor from
  `register` said in clear (beside sealed content, or on an unsealed frame, at error); the push
  ends the entry; a register answer takes no floor or read mark; the entry is KEPT when the roster
  is unreadable, the push finds no row, or its save fails; a decline gives its ask back and takes
  nothing, and declines from every other device end the asking.
- `groupActions.historyBundle.test.ts`, `groupActions.historyEntitlement.test.ts` - the push sends
  the state and no message, never reading the store, addressed or (an older server) broadcast; the
  entitlement cases it used to carry are asserted on the answer to an ask.
- **Owed on a pre-release**: reading 2 of the nicknames row with the new member's device NOT
  connected at "Ajouter" (backlog (entry deleted 2026-11-18, every half read)).
  The `sessionAuth` callback that runs the fresh-join reconciliation is not drivable from a unit test
  (`buildConversationRow.onePolicy.test.ts` says why); its `installed` input is proven above, and
  that reading is the proof of the callback itself.

### What proves the seal

- `mls-core`: `history_seal.rs` - a seal opens with its secret, not with another ask's, not under
  another AAD, not after a changed byte; two seals differ; malformed inputs are typed.
- client: `historySeal.wasm.test.ts` - the TS half (AAD, content encoding, typed refusal) on the BUILT
  WASM engine: a relayed answer (another answering device), another ask, another conversation are
  refused; identities bind case-insensitively; non-sealed bytes are `malformed-sealed`.
- client: `historyAddressing.test.ts` - every ask carries a distinct key paired with the secret kept
  beside it; an engine that cannot mint sends no ask; the join ask holds no secret; the secret is
  wiped on close, replace, eviction and forget, and the copy an open holds survives them.
- client: `groupActions.historyEntitlement.test.ts` - an addressed answer to a keyed ask is sealed and
  opens to exactly what its reader may read; a keyed ask (digest, pull or range) the server would have
  answered by broadcast is answered nothing, at error; an engine that cannot seal sends nothing.
- client: `systemMessageHandler.bundleAddressing.test.ts` - a sealed answer is opened and ingested,
  still held to its ask's bound; one bound to another device, or to the same device id under another
  user, is refused; bytes that do not open take no answerer slot; our engine failing is said apart
  from bytes that do not open; a sealed join push and a sealed broadcast are refused; an unsealed
  answer to a keyed ask is ingested and said once.
- **Owed on the rig: GRP-ADDR-1**, now with the seal: A's new device logs its chunks `addressed to ...,
  sealed`, restores M1..Mn, and nothing logs a `REFUSED`.

## An answer outlives the page that asked (2026-12-05)

**What was seen.** A NEW device admitted to many groups at once (a mint, the rig's
`becomeANewDeviceAndConfirm`, sittings S4 and S7 of 2026-11-18, and the readings of 2026-12-01, 12-04
and 12-05) logged error-level `[HISTORY_ADDRESSED] REFUSED an addressed history_bundle ... no-open-ask
(0 message(s) not ingested)` lines, a few to two dozen per mint, the same line a forged frame earns.
The backlog entry (deleted with the fix) read them as unsolicited join pushes; **the console logs say
otherwise.** In each one kept (S7's, and those of 2026-12-01 and 12-05) the page RESTARTED (`Initialised in WEB mode`, then
`Verifying PIN...`) within seconds of the Welcomes, and every refused frame came after the restart:
the inviter's push for a group whose admission the earlier page had logged (`admitted - the inviter's
push is solicited`), or the sealed answer to a digest the earlier page had sent (sealed, so the clear
frame carries no message and the line says `0`). The S7 line with 43 messages was the other shape: one
device elected twice for one ask answering it twice, fixed at its source by #4061 and classified
`answered-already` since.

**Why.** The server routes an addressed answer to the DEVICE (`recipientDevices`), so it reaches
whichever page of that device holds the socket when it leaves - and the asks lived in the memory of
the page that made them. A restart between an ask and its answer is ordinary (a reload by the user, or by the rig after a
mint), so the refusal was the designed outcome reported as an accusation.

**Built: two durable facts, per account and device, written where the ask is made**
(`historyAddressing.ts`, `startHistoryAskSession`, bound by `setupMessageHandler`):

- **the admission** (`ACCOUNT_KEY.historyJoinAsks`: device, group, inviter, when). The push carries no
  key, so a later page re-opens the join ask from it and TAKES the push - floor, read marks, pins and
  register, as the admitting page would have; still the inviter's alone. **Let go when the FIRST push
  is taken** (its chunk marked `last`), or when the page pushes it out of its open asks (review of
  #4454): the push is the one answer that is not add-only, and an honest inviter pushes once from one
  device, so waiting for the two answerers that close an ask in memory would have kept it for months
  and let any later page take a second push from the inviter. **Honoured across ONE restart**: the
  record is also let go when a page re-opens it, the ask then living in that page's memory alone, so
  an inviter that never marks `last` (or a push cut by a second restart) re-opens nothing more - the
  newcomer's own register ask covers that state ([above](#the-newcomer-asks-for-its-register-2026-11-17)).
  Re-opening it never pushes one of the page's own asks out. A FIFO of 256, state and never a clock.
- **the request id of every keyed ask, with the page that made it** (`ACCOUNT_KEY.historyAsksMade`:
  page id minted at the session's start, device, group, id - never the secret, which stays in page
  memory, see [the secret's lifetime](#the-secrets-lifetime)). An answer to one an EARLIER page made
  cannot be opened, and is refused as `ask-no-longer-held`, said at debug as what it is: its key gone
  with that page, the next reconciliation asking again. Let go when an answerer finishes it, so an
  answer re-sent after a restart to an ask already answered is `ask-already-closed` (marked closed, not deleted: see "A redelivered answer" below); and an ask THIS
  page made and pushed out is also `no-open-ask`, since nothing honest answers it here. A FIFO of 512.
  The cost of that choice: a re-elected second answerer whose answer lands only after a restart, the
  first having finished, is refused at error - as it was before. (An answer redelivered after a restart is NOT that case: [below](#a-redelivered-answer-is-the-same-answer-2026-12-25-heal-revoke-5).)

**A late answer to a closed ask (2026-12-10).** When both answerers have finished an ask it is let go,
and a later copy (the same account's other seat answering after the first two) used to read
`no-open-ask` at error. The ask id is now kept in a bounded FIFO of closed ids (64 per group, durable
state, no clock): a copy naming one is `ask-already-closed`, said at debug and ignored. An id never
asked, or pushed out of that list, is still `no-open-ask`. (The in-memory list is per page; the durable mark below survives a restart.)

**A redelivered answer is the same answer (2026-12-25, HEAL-REVOKE-5).** The queue acknowledges a drain's
frames when the drain ends, so a page that restarts mid-drain has APPLIED frames the server still holds
unacknowledged, and hands them again to the next page (same `qId`, seen on dev: 7 refusals on a freshly
minted device, every one a `qId` the earlier page had processed two seconds before; the sender was the
account's own other seat answering our digests). The ask had been finished and let go, so the copy read
`no-open-ask` at error. The durable record of a keyed ask is now MARKED `closed` when an answerer finishes
it, not deleted: a copy naming it is `ask-already-closed` (debug), still opens nothing. Closed marks live in their own bound (128) beside the 512 open asks, so they never push an unanswered ask out. The mark is written when the `last` chunk is taken, before its rows are stored: a crash in between loses that copy, and the next reconciliation asks again (the same outcome as before the mark). An id never made,
another device's, and a join push (whose record is the permission itself, let go on purpose) are unchanged.
Proved by `historyAddressing.durable.test.ts` ("told from a forgery - a frame redelivered after a restart").

`no-open-ask` keeps its error level. A device minted on the same account in the same browser inherits
nothing: both records name the device. **Cost:** both lists are read from `localStorage` ONCE, at the
session's start, and written through from memory - an ask or an admission costs one serialisation
of its list (at most 512 small objects, about 50 KB), never a read and parse of it, which matters in
a mint's burst of a hundred-odd Welcomes and digests. That assumes ONE WRITER per account and
device: only the leader tab runs the MLS client and its handler, and the binding is dropped the moment
the session's client is let go (`mlsHolder.ts`: a sign-out, a revoked device, a failed login), so a
list read at a session's start is never written back over a wipe of that account. Proved by `historyAddressing.durable.test.ts`
(one push, a restart, the same and a second inviter device refused; a push never marked `last`
honoured across one restart and not two; a write after the session's end restoring nothing; an answered ask re-sent after a
restart classified `ask-already-closed`, the keyed cap not pushing open asks out; a same-page eviction refused here and excused only on a later page),
`systemMessageHandler.bundleAddressing.restart.test.ts` (six groups admitted at once, a restart,
every push taken, no `REFUSED`) and `setupMessageHandler.test.ts` (the handler binds the account and
device: a restarted handler takes the push), `mlsHolder.historyAsks.test.ts` (a reset and a
retirement unbind at once).

## Decided: a quote of an earlier message

**A reply quoting a message from before a member's arrival SHOWS that member the quoted text -
decided by the user, 2026-10-22.** The quote rule stays a broadcast that reads the union of gaps
only. Extending it to every before-arrival span would blank every quote older than the newest
member, for everybody, and that cost was declined. Nothing is built for it.

## What proves it

- chat-delivery: `messaging.durability.spec.ts`, `on a conversation group` - a non-addressed device
  of the group gets no queued row and no publish; a durable or incapable addressee is refused; the
  row and the live frame carry `addressed`.
- chat-delivery: the same block - one undeclared session field, an older gateway's `true`, or no
  field at all refuses the device; the publish re-checks atomically; a key-group answer is never
  marked. `addressing.redis.spec.ts` runs the check-and-publish script against a real Redis (CI:
  `boot-nest-apps`, refused if skipped). `messaging.pending-page.spec.ts` - a fetch that does not
  declare the capability is served no addressed row. `migrations.lock-timeout.spec.ts` - 035 sets
  its `lock_timeout` before it alters the table.
- gateway: `addressing.rs` - the edge filter, the field naming; `redis_it` runs both presence
  scripts against a real Redis (CI: `test-rust`, failing rather than skipping when unset): the
  expiry, an older gateway's `true`, the presence going with the last session on any process, no
  resurrection after a leave, nothing written by a refused call, concurrent sessions.
- client: `frameDelivery.socketUrl.test.ts` - both socket openers declare the capability through
  `gatewaySocketUrl`; `mlsDeliveryApi.pending.test.ts` - so does every page of the pull;
  `historyAddressing.test.ts` - at most two answerers per ask.
- client: `historyAddressing.test.ts` (the open asks, the bounds, every ask carries an id),
  `systemMessageHandler.bundleAddressing.test.ts` (rule 5 on receipt),
  `setupMessageHandler.addressedGate.test.ts` (only a history answer may be addressed),
  `groupActions.historyEntitlement.test.ts` (rules 1-2, the legacy broadcast, an unroutable device),
  `mlsDeliveryApi.addressed.test.ts` (the typed refusal, the server flag).
- **Owed on the rig: GRP-ADDR-1** - three devices: member A's NEW device asks, newcomer C (added after
  messages M1..Mn) is online; C must log no `[HISTORY_BUNDLE] ... received` for A's answer and hold
  nothing before its arrival, while A's new device restores M1..Mn
  ([cross-client-testing](../cross-client-testing.md)).
