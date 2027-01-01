# Canari - technical wiki (map)

Reference in English for maintainers and AI agents. **New here, or not a developer?** Start with
[the French path for newcomers](../user-guide/prise-en-main/index.md) and, for a handover,
[the handover guide](../user-guide/passation.md). Every page follows
[the documentation standard](documentation-standard.md): how it works today, rules in force with their
reason, no history (the changelog and git keep that).

**Before touching an area, read the pages of its area in [durable-rules](durable-rules.md).** What is planned:
[plan](plan.md) (generated) and [backlog.d](backlog.d/README.md); the charter: [principes](../principes.md).

## System

- [architecture](architecture.md) - services, Nginx routing, auth flow; [libs](libs.md); [glossary](glossary.md)
- [development](development.md) - local setup and commands; [CI/CD and releases](cicd.md); [desktop app](desktop-app.md) (Windows, Linux, macOS; signing opt-in by secret)
- [documentation standard](documentation-standard.md); [roadmap](roadmap.md); [open questions](open-questions.md)

## Services (`apps/`)

- chat-delivery ([index](services/chat-delivery.md)): queue, groups, devices, jobs, MLS routes, push, link preview
- chat-gateway: [WebSocket and gateway](services/chat-gateway.md), [presence](services/chat-gateway-presence.md), [socket ticket](services/socket-ticket.md)
- core-service: [overview](services/core-service.md), [users](services/core-service-users.md), [avatars](services/core-service-avatars.md)
- [association-creation-requests](association-creation-requests.md): a student asks for an association, the BDE decides
- social-service: [index](services/social-service.md), [channels](services/social-service-channels.md), [communities](services/social-service-communities.md), [posts](services/social-service-posts.md), [associations](services/social-service-associations.md), [reels](services/reels.md)
- media-service: [overview](services/media-service.md), [retention](services/media-retention.md), [reclaim and erasure](services/media-reclaim-and-erasure.md), [Postgres state](services/media-state-postgres.md), [segmented format](services/media-segmented-format.md), [streaming upload](services/media-streaming-upload.md), [client download](services/media-client-download.md)
- lives: [overview](services/lives.md), [viewers](services/lives-viewers.md), [preview](services/lives-preview.md), [chat](services/lives-chat.md), [moderation](services/lives-moderation.md), [replays](live-replays.md)
- call-service: [SFU](services/call-service.md), [p2p](services/call-service-p2p.md), [call record](services/call-service-record.md)
- [NestJS framework rules](services/nestjs-framework.md)

## Protocols and encryption

- [MLS protocol](protocols/mls-protocol.md), [recovery ladder](protocols/mls-recovery-ladder.md), [desync prevention](protocols/mls-desync-prevention.md), [key-package pool](protocols/key-package-pool.md), [conversation-kind marker](protocols/conversation-kind-marker.md) ([pre-capability remint](protocols/key-package-pool-remint.md), [welcome delivery window](protocols/key-package-pool-welcome-window.md), [part 2](protocols/key-package-pool-welcome-window-2.md), [empty-pool warn](protocols/key-package-pool-empty-warn.md), [conversation-kind filter](protocols/key-package-pool-kind-filter.md)), [availability with no holder](protocols/mls-availability-no-holder.md), [the foreground checkpoint's write token](protocols/mls-state-write-token.md), [admission](protocols/admission-fix-forward.md), [admission slice 5](protocols/admission-fix-forward-slice-5.md), [post-quantum migration plan](protocols/mls-post-quantum-migration-plan.md)
- [channel encryption (Graine)](protocols/channel-encryption.md), [Graine state machine](protocols/mls-graine-state-machine.md), [DM versus community](protocols/dm-vs-community-encryption.md), [Graine removal](protocols/graine-removal-tracker.md), [sealed names](protocols/sealed-names.md), [slice E1 design](protocols/sealed-names-slice-e1-design.md), [slice E1 protocol](protocols/sealed-names-slice-e1-protocol.md), [slice E1 writers as built](protocols/sealed-names-slice-e1-writers.md), [slice E2, the readers](protocols/sealed-names-slice-e2.md), [slice E2c and E2d](protocols/sealed-names-slice-e2-cd.md), [the mirrored heal](protocols/sealed-names-mirrored-heal.md), [sealed nicknames](protocols/sealed-nicknames.md), [nicknames N3, the readers](protocols/sealed-nicknames-readers.md), [sealed group pictures](protocols/sealed-group-pictures.md)
- [message size padding](protocols/message-size-padding.md)
- [the server no longer reads a reaction emoji](protocols/reaction-notice-2026-12.md)
- [history reconciliation](protocols/history-reconciliation.md), [history answers](protocols/history-answer-addressing.md)
- [VSS dossiers](protocols/vss-dossiers.md), [the life cycle entries](protocols/vss-life-cycle.md), [the anonymous path and costs](protocols/vss-dossiers-anonymous-path.md), [referent devices](protocols/vss-referent-devices.md), [attachments](protocols/vss-attachments.md), [the referents' notes](protocols/vss-notes.md) - how a dossier is sealed end to end to named referents only
- [content-free push](protocols/content-free-push.md) ([December 2026 decisions](protocols/content-free-push-2026-12.md)), [WP-W4 envelope wakes](protocols/content-free-push-wp-w4.md), [WebSocket protocol](protocols/websocket-protocol.md), [API surface](protocols/api-surface.md), [own-device fingerprints](protocols/own-device-fingerprints.md), [a self group is joined on its tree](protocols/self-group-joined-on-its-tree.md)

## Frontend

- Foundations: [demo mode](frontend/demo-mode.md) (`bun run demo`, the interface with fictional data), [architecture](frontend/architecture.md), [design reference](frontend/design-reference.md), [controls](frontend/controls.md), [section backdrops](frontend/section-backdrops.md), [section navigation](frontend/section-navigation.md), [local-first UI](frontend/local-first-ui.md), [offline and weak network](frontend/offline-and-weak-network.md), [cold start](frontend/cold-start.md), [the restore replay group barrier](frontend/restore-replay-group-barrier.md), [guided help](frontend/guided-help.md), [universal search](frontend/universal-search.md), [sharing](frontend/sharing.md), [sounds](frontend/sounds.md), [emoji](frontend/emoji.md), [reply quote of a deleted parent](frontend/reply-quote-deleted-parent.md), [forwarded-message label](frontend/forwarded-message-label.md), [SEO](frontend/seo.md), [web build hashes](frontend/web-build-hashes.md), [testing a mounted page](frontend/testing-mounted-pages.md), [the `localReady` boot design](frontend/local-ready-boot-design.md), [its `isLoggedIn` readers](frontend/local-ready-readers.md)
- Encryption client: [MLS WebAssembly](frontend/mls-wasm.md), [shared worker](frontend/mls-shared-worker.md) ([socket and persister](frontend/mls-shared-worker-socket-and-persister.md), [gates](frontend/mls-shared-worker-socket-and-persister-gates.md), [service environment](frontend/mls-shared-worker-service-environment.md)), [local store rebuild](frontend/local-store-rebuild.md), [backup](frontend/backup.md)
- Native: [mobile](frontend/mobile.md), [Android and iOS parity](frontend/android-ios-parity.md), [iOS notification ownership](frontend/ios-notification-ownership.md), [notification latency](frontend/notification-to-conversation-latency.md), [screen orientation](frontend/screen-orientation.md), [leaving in-app browsers](frontend/leaving-in-app-browsers.md), [app icons](frontend/app-icons.md)
- Media: [media frame](frontend/media-frame.md), [video preparation](frontend/video-preparation.md), [voice-note transcription](frontend/voice-transcription.md) ([native design](frontend/voice-transcription-native.md), [TinyASR](frontend/voice-transcription-tinyasr.md)), [keyboard and send motion](frontend/keyboard-and-send-motion.md), [markdown](frontend/markdown-coherence.md)
- Modules: [auth](frontend/modules/auth.md), [chat](frontend/modules/chat.md), [pull keyset cursor](frontend/modules/chat-pull-keyset-cursor.md), [calls](frontend/modules/calls.md), [posts](frontend/modules/posts.md), [reels](frontend/modules/reels.md), [reels in chat](frontend/modules/reels-in-chat.md), [reel editor](frontend/modules/reel-editor.md), [video player](frontend/modules/video-player.md), [live](frontend/modules/live.md), [live production](frontend/modules/live-production.md), [live scaling](frontend/modules/live-scaling.md), [forms](frontend/modules/forms.md) ([reviewing an answer](frontend/modules/forms-answer-review.md)), [payments](frontend/modules/payments.md), [calendar](frontend/modules/calendar.md) ([phone agenda](frontend/modules/calendar-phone-agenda.md), [recurring events](frontend/modules/calendar-recurrence.md)), [associations](frontend/modules/associations.md), [admin](frontend/modules/admin.md) ([platform page redesign](frontend/admin-platform-redesign.md)), [CanaQuiz](frontend/modules/canaquiz.md) ([characters](frontend/modules/canaquiz-characters.md), [ordering](frontend/modules/canaquiz-ordering.md), [slider](frontend/modules/canaquiz-slider.md), [word cloud](frontend/modules/canaquiz-word-cloud.md), [open answer](frontend/modules/canaquiz-open-answer.md), [scale](frontend/modules/canaquiz-scale.md), [pin and brainstorm](frontend/modules/canaquiz-pin-brainstorm.md), [reliability](frontend/modules/canaquiz-reliability.md)), [minesweeper](frontend/modules/minesweeper.md) ([stats screen](frontend/modules/minesweeper-stats.md)), [media batch stack](frontend/modules/media-batch-stack.md)
- [Forms: seats, early-bird price and instalments](frontend/modules/forms-seats-earlybird-instalments.md) - G-SEATS and G-DATEPRICE built, G-DEPOSIT designed (owner, 2026-12-25)
- [Forms: an anonymous answer's copy in Mes notes](frontend/modules/forms-anonymous-answer-copy.md) - the sealed device outbox, the leader tab's post, the read-back (owner, 2026-11-21; built 2026-12-29)
- [Form answers: erased one year after the form closes](forms-answer-retention.md) - the daily purge, what "closed" means, what stays (owner, 2026-12-27)

## Product areas

- People and access: [profiles and access](profiles-and-access.md), [association permissions](association-permissions.md), [association homonyms](association-homonyms.md), [sessions](sessions.md), [access token keys](access-token-keys.md), [MiGallery notices](migallery-notices.md), [visitor sign-in](visitor-sign-in.md), [anonymous surface](anonymous-surface.md), [spaces and audiences](spaces-and-audiences-reform.md), [event slice validation](event-slice-validation.md), [account erasure](account-erasure.md), [account restore](account-restore.md), [account suspension](services/account-suspension.md)
- Moderation: [moderation and blocking](moderation-and-blocking.md), [moderation authority](moderation-authority.md), [community moderation journal](community-moderation-journal.md), [read-receipt privacy](read-receipt-privacy.md), [retention settings](retention-settings.md)
- Money: [cotisations](cotisations.md) ([tiers](cotisations-tiers.md), [checkout](cotisations-checkout-and-closing.md), [paid not granted](cotisations-paid-not-granted.md), [legacy seeding](cotisations-legacy-seeding.md), [Cercle top-ups](cotisations-cercle-topups.md)), [Lydia API](lydia-api.md), [Lydia flow](lydia-contract-flux.md), [public paid forms](public-paid-forms-chantier.md), [Stripe archive](stripe-archive.md), [Cercle link](cercle-link.md)
- Mail: [mail client](mail-client.md), [transport](mail-client-transport.md), [thread](mail-thread.md), [reactions](mail-reactions.md)
- Reporting: [the first real scheme, runbook](vss-first-scheme.md), [VSS reporting](vss-reporting.md) (the HVSSD scheme hosted in Canari, `VSS_ENABLED` on in production from 1.12.1 with no scheme), [the referents' space](vss-referents-space.md), [the security model for an audit](vss-security-model.md)
- Other: [Calendrier](timetable.md), [bookings](bookings-chantier.md), [event participation](event-participation.md), [offline event create](event-offline-create.md), [birthdays](birthdays.md), [campus map](carte-vie-asso.md), [engagement](engagement.md), [offline](offline.md), [offline comment writes and saved copies](offline-comment-writes-and-saved-copies.md), [notice seen](notice-seen.md), [search contract](search-contract.md), [MiConnect console](miconnect-console.md), [usage dashboard](usage-dashboard.md), [accounts per campus](usage-accounts-per-campus.md), [app log submission](app-log-submission.md)

## Infrastructure and operations

- [nginx](infrastructure/nginx.md), [docker](infrastructure/docker.md), [databases](infrastructure/databases.md), [Cloudflare edge](infrastructure/cloudflare-edge.md), [dev environment](infrastructure/dev-environment.md), [dev bench seats](infrastructure/dev-bench-seats.md), [estate migration](infrastructure/estate-migration.md), [logging](infrastructure/logging.md), [host updates](infrastructure/host-updates.md)
- Identity: [Authentik](infrastructure/authentik.md), [MiConnect sign-in paths](infrastructure/miconnect-sign-in-paths.md), [identity sources](infrastructure/identity-sources.md), [CAS callback state](infrastructure/cas-callback-state.md)
- Backups and storage: [backup](infrastructure/backup.md), [every backup and who holds its copy](infrastructure/every-backup-and-who-holds-its-copy.md), [storage and retention](infrastructure/storage-and-retention.md), [storage forecast](infrastructure/storage-forecast.md), [media reclaim runbook](runbooks/media-reclaim-switch-on.md)
- Limits: [request body ceiling](infrastructure/request-body-ceiling.md), [host WAF body limit](infrastructure/host-waf-body-limit.md), [upstream reachability](infrastructure/upstream-reachability.md), [migration baseline](infrastructure/migration-baseline.md), [DSI log retention](infrastructure/dsi-log-retention-request.md)
- Server rebuild: [MIGRATION](../../infrastructure/MIGRATION.md)

## Quality and testing

- [testing methodology](testing-methodology.md), [test suite](test-suite-reform.md), [mechanism audit](mechanism-audit.md), [dead code](dead-code.md), [build warnings](build-warnings.md), [workflow migration](workflow-migration.md), [ecosystem convergence](ecosystem-convergence.md)
- Real-device verification: [device verification](device-verification.md) (index of the bench, the traps per device, the checks and the reference values), [phone comparison](phone-comparison.md); the cross-client rig: [testing](cross-client-testing.md), [campaign](cross-client-campaign.md), [iOS](cross-client-ios.md), [harness findings](cross-client-harness-findings.md)

## Compatibility, stores, compliance

- [legacy compatibility](legacy-compatibility.md) - every shim and the condition that retires it
- [route callers](route-callers.md) - the gate that every served route has a caller or a declared reason, the exceptions and the orphans to decide
- Stores: [communication material, every asset and its source](communication.md), [store listings](store-listings.md), [review checklist](store-review-live-checklist.md), [UGC answers](store-ugc-answers.md)
- GDPR: [register of processing](compliance/register-of-processing.md), [data subject requests](compliance/data-subject-requests.md), [breach procedure](compliance/breach-procedure.md), [DPO dossier](compliance/dso-dossier.md), [MiGallery DPIA](compliance/dpia-migallery-faces.md) and [its new-photos notice](compliance/dpia-migallery-new-photos-notice.md)

## Work in progress and records

[backlog](backlog.md) (what the owner owes), [backlog.d](backlog.d/README.md) (one file per planned item), [decisions](decisions/README.md) (one file per owner decision).
