## P2 - NO REFUSAL CAN BE TOLD FROM ANOTHER, BECAUSE ONLY SOME ENDPOINTS CLASSIFY AT THE THROW

target: 1.10.2

_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.9.2; 1.10.0 holds in-flight work only)._

_2026-12-05: moved to 1.9.2 when 1.9.0 was cut to a weekly size (owner, 2026-12-05)._

_2026-12-01: moved to 1.8.5 when 1.8.4 shipped._

The English-on-a-French-screen sweep is finished ([durable-rules](../durable-rules.md), [social-service](../services/social-service.md)).
Every frontend API module and the delivery and core services now classify at the throw (2026-10-10 to 2026-10-19: `ApiRefusalError`, `refusalFromResponse`, one stable code per actionable refusal worded by `describeRefusalCode`, [table](../services/chat-delivery.md#refusal-codes---one-stable-name-per-refusal-a-member-can-act-on-2026-10-19)). Worded but waiting for a caller that types the refusal: `NOT_A_MEMBER` on notification settings, `USER_BLOCKED` on add-member, `ADMIN_SELF_DEMOTE` (no admin screen calls it).
**2026-11-30, first slice shipped:** the ten answers every community and salon route shares are coded ([social-service](../services/social-service.md#the-community-and-salon-refusals-share-ten-codes-2026-11-30)). **Still owed:** the rest of the social-service refusals, about 480 sites (poll, validation, `associations`, `posts`, `forms`, `follows`, `moderation`), one registry and wording per service area. The
`sessionAuth.ts` site closed with step 2 of the damaged-MLS-state P1 (PK1): the init throws typed errors,
and `serverProse.test.ts`'s allowlist is empty.
