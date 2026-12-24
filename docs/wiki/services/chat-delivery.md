# chat-delivery-service

## Purpose

The MLS API layer of Canari: devices and key packages, groups and memberships, the per-device
frame queue, push notifications and the link-preview and PIN helpers. It stores and routes
ciphertexts only; all encryption is client-side ([mls-protocol](../protocols/mls-protocol.md)). The
real-time socket is the [chat-gateway](chat-gateway.md), not this service.

## Where it lives

- Code: `apps/chat-delivery-service/src` (NestJS, port 3010 unless `PORT` is set). Entry `main.ts`,
  module `app.module.ts`, jobs `app.controller.ts`, controllers in `controllers/`, the frame engine
  in `services/messaging.service.ts`, entities in `entities/`, SQL migrations in `migrations/`.
- Short app README: `apps/chat-delivery-service/README.md`. Framework facts shared with the other
  NestJS services: [nestjs-framework](nestjs-framework.md).

## How it works today

| Store | Content |
| --- | --- |
| PostgreSQL | devices and key packages, groups and memberships, `queued_message` and shared payloads, push tokens and records, PIN verifiers, notification preferences, revocations, ledgers (entities listed in the topic pages) |
| Redis | `chat:messages` pub/sub to the gateway, `group:members:{groupId}` gateway routing sets, `history:{groupId}` streams, add and commit locks, `pending_welcome:*` sets and `pending_welcome_notify:{userId}` lists |
| Firebase and APNs | push transport ([push transport](chat-delivery-push-transport.md)) |

A frame enters through `POST mls/send` or `POST mls/welcome`, is queued per device, published on
`chat:messages` when the device is online and pushed when it is not
([queue](chat-delivery-queue.md)).

## The pages of this service

| Area | Page |
| --- | --- |
| The frame queue: send, idempotency, queue bounds, pulling, history stream | [queue](chat-delivery-queue.md) |
| What a group owns, the orphan sweep | [groups](chat-delivery-groups.md) |
| Devices: registration, cap, revocation, ban window, orphans | [devices](chat-delivery-devices.md) |
| Every periodic job and its interval | [jobs](chat-delivery-jobs.md) |
| Routes: devices, groups, membership, refusal codes, path parameters, no admin bypass | [api](chat-delivery-api.md) |
| Routes: messaging, relay, invitations | [messaging API](chat-delivery-api-messaging.md) |
| Locks, calls, internal routes, health, environment variables | [internal](chat-delivery-internal.md) |
| Background Welcome and Welcome by reference | [background Welcome](chat-delivery-mls-background-welcome.md) |
| The stale-phone catch-up of a background admission and its queue bound | [catch-up](chat-delivery-mls-background-admission-catch-up.md) |
| Key-group frames stored once | [key-group frames](chat-delivery-mls-key-group-frames.md) |
| Roster seats, creation bootstrap, invitation asks | [roster](chat-delivery-mls-roster.md) |
| Stranded seats, commit-log health, accusation ledger | [reports](chat-delivery-mls-reports.md) |
| Push: registration | [registration](chat-delivery-push-registration.md) |
| Push: transport and payload | [transport](chat-delivery-push-transport.md) |
| Push: delivery records | [delivery records](chat-delivery-push-delivery-records.md) |
| Push: client-side behaviour | [client](chat-delivery-push-client.md), [outbox mirror](chat-delivery-push-outbox-mirror.md) |
| PIN, SSRF guard, link preview endpoints | [security](chat-delivery-security-and-link-preview.md), [link preview](chat-delivery-link-preview.md) |
| Notification categories, conversation level, @tous | [notification preferences](chat-delivery-notification-preferences.md) |
| One live 1:1, Mes notes, expected log lines | [conversations](chat-delivery-conversations.md) |

## Rules in force

- The server never holds keys or plaintext, because MLS runs only in the clients
  ([channel-encryption](../protocols/channel-encryption.md)).
- Every frame reaches a device through ONE function (`deliverQueuedFrame`), because two routes building
  their own envelope diverge exactly where a request body differs from a stored row
  ([queue](chat-delivery-queue.md#one-way-a-frame-is-delivered)).
- Conversation data has no platform-admin bypass, because membership is the only authority over a
  conversation ([api](chat-delivery-api.md#no-platform-admin-bypass-on-conversation-data)).
- A job that deletes data names what it may touch, and a job that only observes deletes nothing
  ([jobs](chat-delivery-jobs.md)).

## How to verify

```sh
cd apps/chat-delivery-service && bun install --frozen-lockfile && node --run test
```

Each topic page lists its own specs.

## See also

[chat-gateway](chat-gateway.md), [core-service](core-service.md), [social-service](social-service.md),
[call-service](call-service.md), [durable-rules](../durable-rules.md), [API surface](../protocols/api-surface.md).

## Routes

The routes are listed in [the API page](chat-delivery-api.md) and [the messaging routes](chat-delivery-api-messaging.md).

## A key group frame is stored once (migration 034, 2026-10-22)

See [the key group frames page](chat-delivery-mls-key-group-frames.md#how-it-works-today).

## Push delivery records - daily totals and the last delivery per device (2026-11-21)

See [push delivery records](chat-delivery-push-delivery-records.md).

## Where the sections went

Migration files cite sections of this page by their old names and cannot be edited (the ledger checksums the whole file). Each moved:

| Old section | Now in |
| --- | --- |
| The creation bootstrap admits the creator alone | [MLS roster](chat-delivery-mls-roster.md) |
| A message sent twice under one id is stored once | [queue](chat-delivery-queue.md) |
| Each item is accused once | [MLS reports](chat-delivery-mls-reports.md) |
| The server's row decides whether a registration is owed; Registered is not permitted | [push registration](chat-delivery-push-registration.md) |
| Mes notes - the self conversation | [conversations](chat-delivery-conversations.md) |
| A conversation's notification level | [notification preferences](chat-delivery-notification-preferences.md) |
