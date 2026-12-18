# User-visible strings, push wording, one-time announcements and vendor names

Who may write a sentence a person reads, and in which layer. The frontend writes user-visible text through Paraglide (the i18n library: `frontend/messages/fr.json` and `en.json`). Native surfaces (push notifications) and the server have their own tables. A newcomer must know that nothing in the type system marks a string as user-visible, so every rule here is held by habit and a few tests.

## Where the code is

- `frontend/messages/fr.json`, `en.json` - the catalogue; `frontend/src/lib/mobile/nativeStrings.test.ts` - the native seam test.
- `apps/chat-delivery-service/src/services/push-payload.ts` (`apnsFallbackBody`, `LONGEST_FALLBACK_LOCALE`), `entities/push-token.entity.ts` (`push_token.locale`), `services/messaging.service.ts` (size budget).
- `apps/social-service/src/push/push-content.ts` - the device-composed push contract.
- `frontend/src/lib/services/PushNotificationService.ts` - registration skip key.
- `apps/core-service/src/platform/announcement.service.ts` (`versionInRange`).
- `apps/core-service/src/payment/payment-provider.interface.ts` (`PaymentProvider`).
- `apps/social-service/src/associations/products.service.ts` - the purchases XLSX export.

## Rules

### Strings

- **Every new user-visible string goes through Paraglide on the first draft.** Because no compiler checks it, and a file's existing raw literals are not a precedent. Detail: [frontend architecture](frontend/architecture.md).
- **No user-facing string names a sensor** (fingerprint, Face ID). Because the sentence is wrong on every device where the other sensor is used. See [auth](frontend/modules/auth.md).
- **A dev-facing string is English, and never reaches a person.** Because a developer sentence is also read by tools (log classifiers, self-tests) that are English: `decideAbsentGroupFate` reasons were French and its designed success path was classed dirty. Translate at the source. See [chat](frontend/modules/chat.md).
- **Giving a refusal a surface makes its string user-visible, so both land in one change.** Because a dev-facing sentence is a decision to report nothing; classify at the throw, switch exhaustively, keep `detail` untranslated and off screen. See [backup](frontend/backup.md).
- **A script that needs a precondition declares it; "remember to run X first" is a missing dependency.** Because when two scripts need it and only one declares it, the other is buggy. See [frontend architecture](frontend/architecture.md).

### Push wording and language

- **The language setting belongs to the app, not to the phone, and the receiver picks it.** Because Paraglide covers the bundle only, so each native surface needs its own table and its own resolver. See [mobile](frontend/mobile.md).
- **The layer that cannot know the reader's language does not write the sentence.** It sends a key from a closed set plus only what is untranslatable (`contentKey`, `actorName`, `contentArg`); a server-side `locale` column is the wrong repair. Enforced by: `apps/social-service/src/push/push-content.spec.ts`.
- **The one exception is where the device composes nothing.** Because `APNS_FALLBACK_BODY` is shown exactly when the iOS extension did not run, so the server carries `push_token.locale`, written by the app that owns the preference. Do not apply a decision to a case it was not made for.
- **A seam no build checks needs a test that reads both sides.** Because native string tables and the app catalogue never meet at compile time: `nativeStrings.test.ts`, mutation-checked by deleting one string.
- **Adding a fact to a registration means revisiting what decides one is owed.** Because the client skipped the POST when the FCM token was unchanged and a locale change reloads the document, so the registration recording the change was skipped; the skip key is `<token>|<locale>` and every other reader of that key must be re-read. Detail: `frontend/src/lib/services/PushNotificationService.ts`.
- **A budget computed once for many devices constrains whatever is later substituted per device.** Size on the longest language (`LONGEST_FALLBACK_LOCALE`, derived from the table, never typed) and pin it with a test that fills a payload to the budget and checks every language fits. Enforced by: `apps/chat-delivery-service/src/services/push-payload.spec.ts`.
- **An APNs `loc-key` is not a free alternative.** Because iOS resolves it against the app bundle and shows the raw key when it does not resolve, with no fallback to `body`; a key-based repair is dated by the oldest install that can still reach the app.

### Announcing something once

- **A filter that refuses is a gate: the caller learns the difference.** Three reasons share one `null` on purpose, because the answer is an envelope (`{ announcement: ... | null }`), never a bare `null` that `res.json()` cannot parse. See [core-service](services/core-service.md).
- **A range with no bounds does not read the value it would have compared.** Because a client sending no version must still receive a range-free announcement (`versionInRange`): ask whether the discriminator is needed before demanding it be valid.
- **"Once per account" is a server row.** Because a reinstall wipes local state and a reappearing announcement is worse than none; `platform_announcement_seen` answers only "has this account seen X", never "is this account current". See [core-service](services/core-service.md).

### A vendor's name belongs to one layer

- **A provider's name in a shared contract makes the contract depend on one implementation.** Put the neutral type in the contract (`ConnectAccountStatusResponse` in `payment-provider.interface.ts`) and keep derivation and the vendor's name inside its implementation. See [payments](frontend/modules/payments.md).
- **After a design change, sweep the source and every output layer for the old name, not only the message catalogue.** Because nothing types a string as user-visible: raw headings, `title=` attributes and error fallbacks, and server-composed words in downloads, mail and PDFs (the purchases XLSX payment column says how it was paid, as `asso_achats_payment_online` does, not who processed it).
- **A generic route does not carry a vendor log tag.** A tag names the layer: `[Payments]` on shared paths.
- **What keeps a vendor's name is what the vendor owns:** per-provider DB columns, a persisted permission flag, an env var, a query param an in-flight flow returns with, and fee arithmetic. Renaming any is a migration, and neutral copy over vendor-specific arithmetic is a new defect.
- **A create form and an edit form that are not one component will not hold the same fields; guard the population.** Because the absence is invisible from either side. A field the server refuses to change is shown read-only with the reason, never hidden. Enforced by: `frontend/src/lib/components/associations/edit/partnershipEditorFields.test.ts` (derives create and update field sets separately from `api.ts`).

## See also

- [Mobile](frontend/mobile.md#the-language-a-notification-speaks), [chat-delivery push transport](services/chat-delivery-push-transport.md#the-one-sentence-the-server-composes), [core-service](services/core-service.md#the-admin-announcement-shown-once-per-account), [payments module](frontend/modules/payments.md#where-a-providers-name-may-appear-and-where-it-may-not), [frontend architecture](frontend/architecture.md#i18n-paraglide), [backup](frontend/backup.md), [auth module](frontend/modules/auth.md), [social-service](services/social-service.md).
