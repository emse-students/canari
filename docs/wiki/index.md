# Canari - Technical Wiki

> Language: English (all technical documentation).
> Audience: developers, LLMs, contributors.

> **Start here: [Durable rules](durable-rules.md)** - every constraint this codebase has paid for,
> indexed by area. `CLAUDE.md` keeps only the rules that apply to every task and points here for the
> rest. Read the section matching what you are about to touch, before you write anything.

## Table of contents

### Architecture

- [Architecture overview](architecture.md) - service topology, Nginx routing, auth flow
- [Shared libraries](libs.md) - proto
- [Glossary](glossary.md) - acronyms and terminology

### Protocols

- [The one-time key-package pool, measured](protocols/key-package-pool.md) - every count, every population, and every rule refuted against the pool nothing reclaims
- [MLS protocol](protocols/mls-protocol.md) - RFC 9420 integration, epochs, forward secrecy, device sync
- [Admission fix-forward](protocols/admission-fix-forward.md) - the end state, the slices and the gate that re-arms the refusal of an entry no member made
- [History reconciliation](protocols/history-reconciliation.md) - how a device works out it is missing messages and gets them: the replacement for the non-terminating `history_request` machinery, and the decisions taken
- [Addressing a history answer (design, step A)](protocols/history-answer-addressing.md) - DESIGN ONLY, revised after its opus review: answers addressed to the asking device and accepted only when solicited, bounded and add-only; A protects against honest servers and answerers only; sealing to an ephemeral X25519 key from `mls-core` comes next
- [MLS defects the campaign measured](protocols/campaign-measured-defects.md) - The reasoning, numbers, recurrences and refuted readings behind the open MLS healing and delivery entries of the backlog
- [MLS desync prevention](protocols/mls-desync-prevention.md) - Server + client tactics to avoid state drift
- [MLS recovery ladder](protocols/mls-recovery-ladder.md) - Step-by-step recovery (commit replay → external join → welcome_request)
- [MLS availability with no holder](protocols/mls-availability-no-holder.md) - Who can get back into a group no live device holds: the audit of 2026-10-31, the owner's decisions D1-D6 (a further device lets itself in when no member device is online; the "cannot be opened here" banner decided by server facts only)
- [MLS + Graine state machine](protocols/mls-graine-state-machine.md) - **Every path, drawn from the code.** Mermaid diagrams with `file:line` on every transition, the duplicate-path table, the dead ends, and the P1/P2/P3 triage
- [Channel encryption](protocols/channel-encryption.md) - **Graine, PHASES 1-5 ARE IN.** Why a salon is not an MLS group, the per-sender seed the server has never held, and the cut that is still owed
- [Graine rotates on a departure (design)](protocols/graine-removal-tracker.md) - DESIGN ONLY, reviewed before code: a commit summary from `mls-core` on every platform, a per-key-group clean run, the fail-safe argument, reuse across an Add by re-distributing the same seed, `joined` keeps rotate-on-add
- [Content-free push (design)](protocols/content-free-push.md) - DESIGN past step 1: every push type's cleartext fields measured from the code, the push envelope for salons and social pushes, Android and iOS mechanics, the honest failure contract, calls kept immediate, several accounts, rollout by `wakeVersion`, WP-W1..W7 with their gates
- [Sealed names](protocols/sealed-names.md) - taking group, community and salon names off the server: every server-side reader of each name column, the design (a name is MLS-carried group state, dated by the server's acceptance of its frame), step 1 built (the device dates a group's name, frames are the authority), steps 2-5 sized
- [DMs and communities, compared](protocols/dm-vs-community-encryption.md) - What MLS-carried DMs and Graine-carried communities each do well, re-measured on production 2026-10-21: group sizes, the rotation rate, the bundle, the queue, and where each can improve
- [WebSocket binary protocol](protocols/websocket-protocol.md) - protobuf wire format, AppMessage, MlsFrame
- [API surface](protocols/api-surface.md) - Full endpoint list across all services

### Backend services

- [chat-gateway](services/chat-gateway.md) - Rust/Axum WebSocket gateway, Redis pub/sub
- [Mail client transport, as built (lot 1)](mail-client-transport.md) - the pipe to the school mailbox: rustls in WASM, the blind relay on chat-gateway (one upstream, eligible accounts only, off by default), the native Tauri socket, HTTP/1.1 and Zimbra JSON SOAP on bytes
- [Usage dashboard](usage-dashboard.md) - who uses Canari, anonymously: distinct people per day, week and month by platform category and version (HyperLogLogs, no id stored), the week-by-hour map, the daily activity totals, and where each is counted
- [call-service](services/call-service.md) - Rust/Axum WebRTC SFU, Cloudflare TURN
- [chat-delivery-service](services/chat-delivery.md) - NestJS MLS API, message queue, sync engine, push
- [core-service](services/core-service.md) - OIDC auth (Authentik), users, Stripe payments
- [media-service](services/media-service.md) - Encrypted blob storage (Garage)
- [media-streaming-upload](services/media-streaming-upload.md) - Design: parts under 8 MiB, bounded-memory upload and download (the host firewall's body limit)
- [social-service](services/social-service.md) - Posts, channels, associations, forms
- [reels](services/reels.md) - CanaReels server half: the `reel` post kind, its 30-day deletion, the API contract
- [lives](services/lives.md) - Live server half (WP-L2, WP-L3): the live row and key, segment ingest, the manifest, deletion at the end; switched off on production
- [Community rework](services/community-rework.md) - the master plan for the community subsystem: what triggered it, the three axes, and the crypto axis still to do
- [NestJS framework](services/nestjs-framework.md) - which major each of the four services runs, why they differ, and what an ESM-only framework did to jest
- [Account erasure](account-erasure.md) - `DELETE /users/me` as a durable, retried, journalled queue; every service's delete set asserted against its schema; what is NOT covered
- [Moderation authority](moderation-authority.md) - the ONE grid of who may do what to whom: every role, every content kind, the owner's target of 2026-11-15 and the gaps with their work packages
- [Reporting and blocking](moderation-and-blocking.md) - the one report store, and what a block does and does not close
- [VSS reporting](vss-reporting.md) - the HVSSD scheme hosted in Canari: dossiers end-to-end encrypted to named referents only, anonymous or identified deposit with a chat, a signed referent chain, handover by cooptation, multi-campus dispositifs (designed 2026-12-15, not built); how a dossier is sealed: [vss-dossiers](protocols/vss-dossiers.md)
- [Mail reactions](mail-reactions.md) - RFC 9078 and Outlook fallback reactions folded into chips under their target; what the client receives, the sending design (2026-12-14)
- [The mail client](mail-client.md) - the school mailbox (RENATER Partage) inside Canari: TLS in the client, a blind relay for the web, the twelve decisions and the measurements (2026-11-27)
- [Read receipt privacy](read-receipt-privacy.md) - every path that can move a salon's "Lu par", its evidence, and the closed chantier (2026-10-14)
- [Sending the in-app log to the team](app-log-submission.md) - the confirmed "Envoyer mon journal a l'equipe" gesture, the admin-only read, the 5-a-day count, the 30-day sweep (2026-12-09)

### Frontend

- [Frontend architecture](frontend/architecture.md) - SvelteKit 5, stores, routing, Paraglide i18n
- [Guided help](frontend/guided-help.md) - the welcome tour and first-time hints: one engine, how to declare a help, a missing target decided by an event, the quiet state, and the per-account seen store
- [Design reference](frontend/design-reference.md) - Messenger and Facebook MEASURED, Canari's 36 font sizes measured beside them, and the scale that replaces them
- [The system actor's picture](frontend/system-actor-avatar.md) - the Canari mark for the system actor (bell row, push), never the initials "CA": one derivation, one component, the guards
- [Keyboard and send motion](frontend/keyboard-and-send-motion.md) - Messenger and Canari measured frame by frame (keyboard rise and fall, a send, the composer bar), the synced IME animation, the keyboard handed to the page before the WebView resizes, the thread's glide
- [Controls](frontend/controls.md) - one 40 px height, one grey edge, three mandatory components (Button, Input, Select) and the ratchet test that fails a screen drawing its own
- [SEO and link previews](frontend/seo.md) - why a login-gated SPA needs server-rendered heads, the sitemap and robots routes, and what each decision follows from
- [Local store rebuild](frontend/local-store-rebuild.md) - how the v23 rebuild of 1.8.1 lost a device's message history (a stale pooled connection, then concurrent opens), the single-flight open and the self-proving swap, tables set aside rather than dropped, and the history records bound to the store's incarnation
- [Demo mode](frontend/demo-mode.md) - `bun run demo`: the interface with fictional data and no Docker or Rust, chosen at build time, how production is proven to carry none of it, how to add a fixture
- [Local-first UI](frontend/local-first-ui.md) - the rule that no interaction servable from local state may await the network, what a shaped link measured on the phone, and the ledger of what is fixed
- [Offline, audited against the owner's rule](offline.md) - 'everything that can be done offline must be doable offline': the queues that exist, every screen's open/queue/failure behaviour, what is fixed and the versions that carry the rest
- [Offline and weak network](frontend/offline-and-weak-network.md) - what each send and load path does offline and on Slow 3G / 2G, measured on the sandbox pair, the root causes with file:line, and the ordered work packages (salon outbox, deadlines, boot chain)
- [Weak-network audit, second pass, 2026-11-10](frontend/weak-network-audit-2026-11-10.md) - every screen's serial round trips at 500 ms RTT on dev, the chains with their cause, the five cut (key-group status reads, profile extras, photo-presence repeats, the estate-wide rate bucket of push registration) and the ranked rest
- [Markdown coherence: toolbar, composer preview and post render one grammar](frontend/markdown-coherence.md) - the `**x **` bug, the tolerance, the cases table
- [Emoji: Noto pictures, replacing the bundled font](frontend/emoji.md) - the SVG set and the svgo plugins measured to damage it, the presentation rule, the gate, and the font until it is deleted
- [iOS: one notification per message](frontend/ios-notification-ownership.md) - the ledger the app and its notification extension share (keyed by conversation and instant, under one file lock), the one place that knows an extension banner was not shown (`willPresent` in front), and why every page banner carries the conversation's thread
- [Sounds](frontend/sounds.md) - every sound the app emits and its trigger, the rule that no audio output is held while nothing plays (the stream a frozen Android app kept `started`), and who owns the audio session category (the silent switch, the Android ringer)
- [MediaFrame](frontend/media-frame.md) - the box a picture, a GIF or a video holds before it arrives: what Discord, WhatsApp, Telegram and Slack carry (sourced), what Canari shifted, and the primitive every renderer uses
- [Video preparation](frontend/video-preparation.md) - every video re-encoded ON the phone to one fragmented MP4 (H.264 + AAC, 720p, ~2.5 Mb/s, a constant 30 fps): the `prepareVideoForUpload` seam, its faults, the device readings, and the A/V sync rig (`tools/video-av-sync`)
- [Voice-note transcription](frontend/voice-transcription.md) - "Transcrire" on the device only: the French WER and speed of tiny, base and small Whisper measured on freely licensed speech, the decision (base q8, 77 MB), the web build (kit served from our origin, hash-checked, worker, local text), and the native design (Android 13+ and iOS offline recognisers)
- [The cold start, measured](frontend/cold-start.md) - every reading behind the under-1 s target, and every hypothesis refuted on the way
- [From a notification tap to a sent reply, measured](frontend/notification-to-conversation-latency.md) - tap to usable conversation, killed and backgrounded, ranked costs and the fix plan
- [UI redesign audit, 2026-10-16](frontend/ui-redesign-audit-2026-10-16.md) - every page against the /admin standard (shell, hub, segmented control, ui controls), the dashboard rebuilt as the app's hub, and the ordered work packages
- [Performance audit under a heavy MLS state, 2026-10-12](frontend/performance-audit-2026-10-12.md) - ranked by cost x frequency: the restore decrypting every message, one whole-state checkpoint per frame (and its WASM seal, measured), the open thread redrawn by every other conversation
- [Web console log audit, 2026-10-12](frontend/web-console-log-audit-2026-10-12.md) - three idle minutes on `/communities`, ranked: a pdf.js worker per refetch, seed bundles that re-read salons for every member, a checkpoint per message
- [Community opening on the Mi 9T, 2026-10-13](frontend/community-open-slowness-mi9t-2026-10-13.md) - a real console and a CPU profile: a sync MLS command freezes the WebView for the rest of a checkpoint (21.8 s of 38.9 s), every bubble resolving its readers' names, and an admin's salon tap landing on a message
- [Opening a community: the budget, 2026-10-14](frontend/community-open-budget.md) - the hub, its salons and a salon's messages timed per condition on the Mi 9T (cold, warm, slow link, 4x/6x CPU, offline): five serial requests on the first-paint path, nothing local, and the 200 ms budget with the fixes that reach it
- [Startup load and send delay, 2026-10-12](frontend/startup-load-audit-2026-10-12.md) - a return after 3 h: 775 already-held seed bundles in the queue, 26 salon re-reads, communities in series, and a salon send with no bubble for 6.1 s
- [A heavy store phone, read, 2026-10-13](frontend/store-phone-reading-2026-10-13.md) - a 15.5 MB state on a Pixel 6a: faces re-mirrored on every salon open, a frozen press, a misleading `[HISTORY]` line, the KeyPackage share of every checkpoint, past-epoch drops, and why logcat holds no JavaScript
- [Mobile architecture](frontend/mobile.md) - Tauri 2, iOS NSE, Android push, native FFI
- [Leaving a Meta in-app browser](frontend/leaving-in-app-browsers.md) - every site blocks Messenger, Facebook and Instagram's WebView and sends the visitor to the browser or the app (draft, 2026-11-25)
- [The universal search](frontend/universal-search.md) - ONE search for the whole app: eight sections, what is matched on the device and what on the server, the in-memory message index and its wipe at sign-out, the keyboard, and what it replaced
- [Sharing into and out of Canari](frontend/sharing.md) - the OS share sheet both ways: the Android SEND filter, the native copy and its handoff file, the "Envoyer a..." picker, and the lots left (share out, the iOS extension, suggestions)
- [App icons](frontend/app-icons.md) - one drawing, the bird at half of what is seen, four generators
- [Android / iOS parity audit](frontend/android-ios-parity.md) - where the two native projects DISAGREE, read from source 2026-08-28
- [Screen orientation](frontend/screen-orientation.md) - portrait everywhere, rotation on the video and camera screens: the one store, Android `requestedOrientation`, the iOS root-controller hook, the lock
- [MLS WASM client](frontend/mls-wasm.md) - openmls compiled to WASM, key management, sync engine
- [The browser-wide MLS worker](frontend/mls-shared-worker.md) - one `SharedWorker` holds the MLS state for every tab: design, measured feasibility, slices
- [Backup and restore](frontend/backup.md) - the `.canari` file, and why a refusal is a code rather than a sentence
- [Auth module](frontend/modules/auth.md) - Login flow, PIN, biometrics, device registration
- [Community rail order](frontend/community-rail-order.md) - The rail's order is the account's (2026-12-07): whole-order write, join at the end, every listing adopts it
- [Chat module](frontend/modules/chat.md) - Conversations, groups, channels, communities
- [Calls module](frontend/modules/calls.md) - WebRTC audio/video calls, CallKit, SFU relay
- [Lives in production](frontend/modules/live-production.md) - the gates, the order of the switch, the read-only preflight, the viewer-cap steps from 24 to none, and the HELD privacy wording
- [Live scaling](frontend/modules/live-scaling.md) - no visible audience ceiling: what bounds a live's audience (the host uplink, ~24), the five options, R2 for the segments, the staged path and the owner's decisions
- [Live](frontend/modules/live.md) - Livestream plan (R4/C9): the user's 2026-10-15 decisions, open questions, work packages; not started
- [Associations module](frontend/modules/associations.md) - Club management, members, calendar, shop, documents
- [Forms module](frontend/modules/forms.md) - Form builder, submissions, cash/Stripe payments
- [CanaQuiz module](frontend/modules/canaquiz.md) - Live quiz anyone can run: slicing, authoring model, where it lives, server-authoritative timing
- [Forms capability audit, 2026-11-06](forms-capability-audit-2026-11-06.md) - what associations need and forms cannot do: the defects (a grid question cannot be submitted), the decided priced grid (`product_grid`: quantity steppers, prices per row/column per category, WP-G0..G5), and the other gaps ranked
- [Calls revival plan](frontend/modules/calls-revival-plan.md) - draft 2026-10-15: decisive tests first, the endpoint x network x call-kind matrix, the App Review video, a server-side switch, WP-C0..C13
- [Calendar module](frontend/modules/calendar.md) - Events, ICS export, global calendar
- [Posts module](frontend/modules/posts.md) - Feed, polls, reactions, comments
- [The video player](frontend/modules/video-player.md) - one player for every surface (owner, 2026-11-09): the glass controls kit, tap = sound / hold = pause / double tap = like, the sound remembered per device, the glass budget and its Android measurement
- [Sharing out of Canari](frontend/share-out.md) - "Partager" on a message, an attachment, a post: the system share sheet, the decrypted copy and how long it lives
- [CanaReels (client)](frontend/modules/reels.md) - The camera tab, the capture screen, publishing a reel, the vertical viewer, save to gallery
- [CanaReels editor](frontend/modules/reel-editor.md) - The post-capture review, editor (text and emoji overlays, one gesture helper), remove-the-sound, and the work-package split
- [CanaReels in a conversation](frontend/modules/reels-in-chat.md) - Design study (2026-10-09): an ephemeral E2E video message in DMs, groups and salons, its model, retention, weak network, work packages
- [Lydia API reference](lydia-api.md) - every call, state and callback, with the source of each fact; [Payments module](frontend/modules/payments.md) - Lydia, products, shop; [Stripe archive](stripe-archive.md) - what Stripe did and why it left; [Lydia contract and flux](lydia-contract-flux.md) - the platform's contract terms entered by an admin, the yearly flux counter, the payout estimate
- [Minesweeper](frontend/modules/minesweeper.md) - No-guess generation, seed + first click, ranked replay, generation cost
- [Admin module](frontend/modules/admin.md) - Dashboard, moderation, platform config

### Infrastructure

- [Docker & services](infrastructure/docker.md) - Docker Compose setup, service dependencies
- [Container logs](infrastructure/logging.md) - the bounded json-file stanza on every service, and the per-deploy archive that keeps a log past the container a deploy recreates, and the privacy policy's 90-day ceiling: what is enforced, what is only reported
- [DSI log retention request](infrastructure/dsi-log-retention-request.md) - what the shared host logs that names a client (journald, nginx and the host's security tooling), the exact setting asked of the DSI for each, and the request in French, drafted 2026-10-16 and not sent
- [Host WAF body limit](infrastructure/host-waf-body-limit.md) - the school-managed firewall refuses large request bodies; why every upload body stays under 8 MiB
- [Request body ceiling](infrastructure/request-body-ceiling.md) - the host WAF refuses a JSON body of more than 1000 leaves; the counting rule, the CI guard that reads every NestJS body DTO, the baseline of debts and the audit of the Rust services
- [Nginx routing](infrastructure/nginx.md) - Route table (source of truth), auth_request
- [Authentik (OIDC)](infrastructure/authentik.md) - Identity provider, OIDC flow, deployment
- [MiConnect sign-in paths](infrastructure/miconnect-sign-in-paths.md) - every way into MiConnect (CAS, Alumni, the routing page, the link step, Settings) on one diagram, what each asks before and after the 2026-11-25 fix, why each change is safe, and what remains
- [Identity sources](infrastructure/identity-sources.md) - what the CAS (OIDC) and the Alumni SSO (SAML) send, measured, what MiConnect keeps, and the claims applications receive
- [CAS callback without state](infrastructure/cas-callback-state.md) - school CAS sign-ins that return with no code: pinned cookie, setting, measurements
- [Mino access](infrastructure/mino-access.md) - who may enter Wiki.js (the D43 gate since 2026-11-27) and its permissions, driven by Authentik groups; Archives MINO (Omeka) retired, and the removal order
- [MiConnect profiles and access](profiles-and-access.md) - the reform decided 2026-09-29: affiliations, spaces, who reaches which app, and the production state it was measured against
- [The MiConnect console in Canari](miconnect-console.md) - the 1.10.0 design (owner, 2026-12-08): admin-only writes through MiConnect's API for profile, groups, activation, links and merges
- [What Canari serves without an account](anonymous-surface.md) - the owner's rule of 2026-11-02 (the public showcase is the ceiling) and every anonymous route, page head and sitemap entry with its verdict: closed, stripped or kept, and why
- [Spaces, audiences and dependencies (proposal)](spaces-and-audiences-reform.md) - PROPOSAL 2026-11-02, for the owner to decide: audience and dependencies as two independent axes with two admin panels, a two-level dependency (an association or list under at most one BDE) and one governor per space, institution-only item narrowing, events and partnerships validated per governor slice, associations vs lists vs institutions compared, the work packages and the owner's open questions
- [Cloudflare edge](infrastructure/cloudflare-edge.md) - the zone configured by hand with no representation in git: what lives there, how to read it, and the tunnel token rotation
- [Upstream reachability](infrastructure/upstream-reachability.md) - the 15-minute report for a public name whose tunnel has no connector (gallery, dev, legacy, production), and the `--protocol http2` decision
- [Databases](infrastructure/databases.md) - PostgreSQL, Redis, Garage
- [The migration baselines](infrastructure/migration-baseline.md) - one generated schema file per service, frozen at a stable tag: how a fresh database is built, what a deploy does with it, how it is proven equal to the chain
- [Backup system](infrastructure/backup.md) - Daily cron, offsite rsync
- [Every backup and who holds its copy](infrastructure/every-backup-and-who-holds-its-copy.md) - One row per data set: machine, copy, schedule, retention, what reports it; the accepted Immich risk
- [Host OS updates](infrastructure/host-updates.md) - the four boxes' security updates, the `#clear` without which the policy is decorative, the 30-second `502` this scope does NOT incur, and the daily run that fails on a finding
- [Dev environment](infrastructure/dev-environment.md) - `dev.canari-emse.fr`: what keeps it apart from production, the full copy and its three strips, the declared version gap, and the one kind of evidence that lifts a merge ceiling
- [Store listings](store-listings.md) - what Play and the App Store show: current texts and what is stale, screenshot sizes, the fictional-demo-data pipeline and its privacy checklist
- [Store UGC answers](store-ugc-answers.md) - what Apple 1.2 and Play's UGC policy ask (filter, report, block, contact, terms), mapped to what the app has and what is missing (WP-L9)
- [Store review for lives](store-review-live-checklist.md) - the guideline 1.2 checklist by screen, the review video shot list, the App Review notes, what the owner provides (WP-L9, draft)
- [Production queue and epoch audit, 2026-10-12](infrastructure/prod-queue-and-epoch-audit-2026-10-12.md) - why `queued_message` reached 93 k rows: repair answers sent to every seat of a new community, and seats of devices with no session left; no client stuck, the reaper by age rejected
- [Storage forecast](infrastructure/storage-forecast.md) - Measured unit costs, the model at 400 daily users, and why the backup scheme fails before the data does
- [Storage and retention](infrastructure/storage-and-retention.md) - Draft audit of 2026-10-11: host disk, volumes, logs and backups measured read-only; the unmeasured remainder is listed
- [Real-time media feasibility](infrastructure/realtime-media-feasibility.md) - measured 2026-10-15: what calls and livestreams can do on the production host; inbound is 443 only and is enough, but the host cannot send UDP out, so the SFU cannot reach Cloudflare TURN - the minimal DSI ask is one OUTBOUND rule, never granted - 1:1 calls are peer to peer by design, so production carries them without it; segmented live over 443 works, ~90-107 Mb/s measured
- [Estate migration](infrastructure/estate-migration.md) - the three VMs moving onto the Portail-etu host and then onto `emse.fr`: the two phases and why they are separate, the decisions taken 2026-09-23, the bun blocker that is REFUTED, and the certificate renewal nothing would reload

### Features

- [Sessions, in every application](sessions.md) - The session model shared by Canari, Sky, MiGallery and Le Cercle: opaque token, rotation, replay, impersonation
- [The passing-computer sign-in](visitor-sign-in.md) - "Ordinateur de passage": a web sign-in whose device ends with its session, and what the browser keeps (owner, 2026-12-03)
- [Account restore on a new Android phone](account-restore.md) - WP-RESTORE-1: a WebAuthn restore key bound to the session that made it, what it restores (a session, never a key), the threat model, the four routes, the native plugin
- [Association permissions](association-permissions.md) - The eleven flags measured from their call sites, the one predicate answering "may this user act here", and the two tiers above a member
- [Cotisations](cotisations.md) - Membership dues: cotisant tags, boutique products, form member pricing
- [Carte de la Vie Asso](carte-vie-asso.md) - Editable poster generator (drag & drop canvas, PDF export)
- [Retention settings](retention-settings.md) - every retention duration in the code, the four an admin sets (stamped at creation, so a lowered one applies to new content only), and how the privacy policy renders the values in force
- [Live replays](live-replays.md) - a finished live kept three days as a CanaReel: the measured cost, the live's own segments served as a replay post, the owner's eight decisions of 2026-11-09, the 20 GB cap, WP-R1..WP-R6 (WP-R1 built)
- [Engagement](engagement.md) - the owner's decisions of 2026-11-07: who a live and a post notify, follow suggestions (the query, measured), the per-account bell, the daily push cap, what each surface reveals, WP-1..WP-10
- [When a notice is seen](notice-seen.md) - a notice is seen when its target page is: its bell row is read and its banner leaves the Android shade / iOS Notification Center, one mechanism for every kind, with the table of how each kind is seen
- [Birthdays](birthdays.md) - day and month on the profile, who sees the date, the ring on the day for everyone, the followers' morning notice: the data, the rules, the proofs

### Compliance (GDPR)

- [Register of processing](compliance/register-of-processing.md) - the Art. 30 register: one row per processing across Canari, MiConnect, MiGallery, Sky, Le Cercle and Portail-etu, the processors, and the OPEN gaps
- [DPIA: MiGallery face recognition](compliance/dpia-migallery-faces.md) - the AIPD: description, necessity, risks (non-members' faces first), measures, residual risk
- [Breach procedure](compliance/breach-procedure.md) - Art. 33/34 runbook: detection, the 72 h clock, who decides, the CNIL notification, the French user notice, the breach register template
- [Data-subject requests](compliance/data-subject-requests.md) - the manual procedure for access, export, erasure and objection within 30 days, the request log, the tables to read per service
- [Dossier for the school's DPO](compliance/dso-dossier.md) - French: the three questions only the DPO can answer, the recipients, the points flagged

### Development & operations

- [Durable rules](durable-rules.md) - the constraints, grouped by area, each linked to the page carrying its reasoning
- [Build warnings](build-warnings.md) - the build prints ZERO warnings: the dynamic-import policy, the Tauri core import style, the chunk-size limit and why lines print twice
- [Plan](plan.md) - every open backlog entry under the version it is planned for, GENERATED in every checkout from each entry's `target:` line and never committed (generated: `bun tools/backlog-plan/plan.mjs`); the readings owed are its checklist
- [Switching on the media reconciler and classification pass](runbooks/media-reclaim-switch-on.md) - the seeded dev rehearsal, the production snapshot and quarantine, the switch order and the checks between steps
- [Roadmap](roadmap.md) - how the plan is ordered, the dated commitments, and the log of every replanning and milestone
- [Backlog](backlog.md) - the rules every entry follows, and the table of what only the user can do
- [backlog.d](backlog.d/README.md) - the backlog itself: one file per entry, each with its `target:` version
- [Open questions](open-questions.md) - questions parked deliberately, with no code until they are answered; an answer becomes a backlog entry or closes the question
- [Legacy compatibility](legacy-compatibility.md) - every shim kept alive for older clients, and the date or condition at which each may be removed
- [The 2026-09-02 workflow migration](workflow-migration.md) - main-only, deploy at the bump, pull requests, local development, `-alpha.N` pre-releases: the decisions, the measurements, the ordered checklist
- [Ecosystem convergence](ecosystem-convergence.md) - The five projects measured side by side: tolerant search, outbound deadlines, the locale under SSR, the head, typed errors, the gates
- [The search contract](search-contract.md) - What every search box in the ecosystem promises, the tolerance ladder, and the roster measurement that chose its numbers
- [Development workflow](development.md) - Local setup, Makefile, Docker Compose, pre-commit hooks
- [CI/CD pipeline](cicd.md) - GitHub Actions: CI on a pull request and again at merge, deployment at the BUMP and never at a push, which estate a release reaches, mobile builds, the self-hosted runner
- [Dead code](dead-code.md) - knip and the unused-translation-key scan: the config, the entry points declared reachable, the ratchet that only lets the counts go down, how to allow-list
- [Device verification runbook](device-verification.md) - The ordered Android + iOS pass: what compiling never proves, and the log line that is the verdict for each check
- [Device readings, 2026-10](device-readings-2026-10.md) - the Mi 9T and iPhone 12 alpha passes of 2026-10-05 to 10-07: what passed, with the evidence, and the bench traps met
- [Bench readings for calls and live, 2026-10-18](device-readings-calls-live-2026-10-18.md) - calls BLOCKED (no tag carries lot 1); the WP-L1 live bench on both phones: 720p fMP4 segments for 36-42 min, a growing MSE source with 0 append errors, bitrate, battery and heat
- [`v1.4.0-alpha.4` read on the Mi 9T, sideloaded, 2026-10-22](device-readings-v1.4.0-alpha.4.md) - version, feed, comments sheet and a CanaReel shot and played; DM and group read, salon and push not read; the log lines left unexplained
- [Testing methodology](testing-methodology.md) - How a result earns belief: the harness faults distilled into rules, plus the environment traps that read as application bugs
- [Test suite reform](test-suite-reform.md) - The whole test estate measured (2026-10-18): where the 16-minute frontend job goes, the gaps found, and the ordered work packages WP-T1..T8, and the generated inventory of every suite with its deletion candidates (`tools/test-inventory`)
- [Mechanism audit](mechanism-audit.md) - What every part of the app is covered by, measured across the board, the unit tests and the hand pass - and the five things nothing watches
- [Cross-client testing](cross-client-testing.md) - The campaign board, state only: the `1.4.1` campaign's rows on dev, each verdict and the commit it ran on
- [The board up to 1.4.0, archived](cross-client-testing-archive-1-4-0.md) - the local-estate ladder from `0.16.3` to `1.4.0`, archived verbatim on 2026-10-24 (Q6): where to look first when a re-run disagrees, worth nothing as a gate
- [Cross-client rig findings](cross-client-harness-findings.md) - Open findings about the instrument itself: debris sweep, the starting-point contract, duplicated helpers, the PIN-verifier strand, the two `canari-harness` directories
- [Cross-client campaign](cross-client-campaign.md) - The campaign's design: the ladder, what it is allowed to contain, the standing rules, the preflight, and what does NOT exist
- [The 1.4.1 campaign on dev](cross-client-campaign-1-4-1.md) - PLANNED: the verdict on the campaign documents, the rig gaps that block a dev run, the MLS core matrix that blocks the `1.4.1` stable (pathological cases included) and what runs after
- [The readings campaign before the 1.10.1 stable](readings-campaign-1-10-1.md) - every reading owed, triaged 2026-12-11: its bucket (web/dev, Mi 9T, iPhone, school mail, production, build), its setup group, its procedure and what PASS looks like, why the two earlier triages did not stick, and the guard (triage in the entry, a ceiling, a stable gate)
- [The 1.4.1 campaign - runners](cross-client-campaign-1-4-1-runners.md) - row by row, how each blocking row is run and recorded, the atom covering it, what is missing, who must be present, and the ten table-driven runners
- [The previous machine's board, archived](cross-client-testing-archive.md) - every verdict taken between 2026-08-14 and 2026-08-30, against production, on a rig whose ledger was lost: where to look first when a re-run disagrees, and worth nothing as a gate
- [The campaign on the iPhone](cross-client-ios.md) - Every board row classified for the iPhone 12 (runs with the adapter / needs a named observable / not an iOS row), the `phone-ios.mjs` adapter and what is still owed
- [Resuming the cross-client campaign](cross-client-campaign-resume.md) - The delta since the 2026-08-30 pause and the ordered restart: what the dev estate and the dependency sweep do to a run, and what they do not
- [Server migration & bootstrap](../../infrastructure/MIGRATION.md) - Bare-metal setup, secrets, data restore, SSH backup

---

## Quick reference

| Concern | Where to look |
|---|---|
| Nginx routing (source of truth) | [`infrastructure/local/Dockerfile.frontend`](../../infrastructure/local/Dockerfile.frontend) |
| Gateway routes | [`apps/chat-gateway/src/main.rs`](../../apps/chat-gateway/src/main.rs) |
| Full MLS API | [`apps/chat-delivery-service/src/app.controller.ts`](../../apps/chat-delivery-service/src/app.controller.ts) |
| i18n messages | [`frontend/messages/fr.json`](../../frontend/messages/fr.json) (source), `en.json` |
| Environment setup | `scripts/setup-env.sh` |
| Available commands | `Makefile` |
| Server bootstrap | [`infrastructure/MIGRATION.md`](../../infrastructure/MIGRATION.md) |
| Protobuf schema | [`libs/proto/canari.proto`](../../libs/proto/canari.proto) |
| Mi 9T vs iPhone comparison (weight, timings, layout findings) | [`phone-comparison.md`](phone-comparison.md) |
