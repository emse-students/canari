<div align="center">
  <img src="frontend/static/favicon.png" alt="Canari Logo" width="200"/>

# Canari

**The end-to-end encrypted social network for École des Mines de Saint-Étienne student life**

*Canari permet à chacun de retrouver toute sa vie étudiante au même endroit, sans être ni pisté, ni manipulé.*
Our principles, in French, in order of importance: [Nos principes](docs/principes.md).

[![Built with SvelteKit](https://img.shields.io/badge/SvelteKit-FF3E00?logo=svelte)](https://kit.svelte.dev/)
[![Powered by Bun](https://img.shields.io/badge/Bun-000000?logo=bun)](https://bun.sh/)
[![Built with Rust](https://img.shields.io/badge/Rust-CE422B?logo=rust)](https://www.rust-lang.org/)
[![NestJS](https://img.shields.io/badge/NestJS-E0234E?logo=nestjs)](https://nestjs.com/)

[![CI](https://github.com/emse-students/canari/actions/workflows/ci.yml/badge.svg)](https://github.com/emse-students/canari/actions/workflows/ci.yml)
[![Release](https://github.com/emse-students/canari/actions/workflows/release.yml/badge.svg)](https://github.com/emse-students/canari/actions/workflows/release.yml)
[![License](https://img.shields.io/badge/license-PolyForm%20Noncommercial%201.0.0-blue.svg)](LICENSE)

</div>

---

## Overview

Canari is the social network for École des Mines de Saint-Étienne student life: news feed,
communities, associations, events, media and messaging in one place. Messaging is one piece of it,
not the whole.
Direct messages and group conversations are **end-to-end encrypted** with the
[MLS protocol](docs/wiki/protocols/mls-protocol.md) (RFC 9420). Community messages are end-to-end
encrypted too, by a different design: each sender seals its messages with a key derived from its own
seed, the seeds are handed out through an MLS key group, and the server stores ciphertext only
([DM vs community encryption](docs/wiki/protocols/dm-vs-community-encryption.md)). Names of groups and
communities are not encrypted yet.

Key features:
- **E2E encrypted messaging** - direct messages, group chats, communities, media sharing (AES-256-GCM key generated on the device; the server stores opaque blobs)
- **Calls** - 1:1 audio and video over WebRTC (Cloudflare TURN relay), with a native ring on the phone
- **Communities** - role-based workspaces and channels
- **Associations** - club pages, membership dues (cotisations), boutique shop, bookings of rooms and slots
- **Forms & payments** - dynamic form builder, online payment through Lydia (shown as "Paiement Canari") or cash, Excel export; Stripe was removed in October 2026 ([archive](docs/wiki/stripe-archive.md))
- **News feed** - Markdown posts, polls, reactions, comments, follows
- **CanaReels and lives** - short vertical videos, and live video broadcasts
- **Agenda** - events, global calendar, ICS export
- **Cross-platform** - Web (SvelteKit), Android & iOS (Tauri 2)

## Architecture

```
Browser / Tauri (Native App)
    | (HTTPS + WSS)
    v
 Nginx  ──auth_request──> core-service:3012
    |
    |-> chat-gateway:3000      (Rust/Axum)  WebSocket, presence, Redis pub/sub
    |-> call-service:3004      (Rust/Axum)  WebRTC SFU relay
    |-> chat-delivery:3010     (NestJS)     MLS API, offline queue, push, sync
    |-> media-service:3011     (NestJS)     Encrypted blob storage (Garage), live segments (garage-live)
    |-> core-service:3012      (NestJS)     OIDC auth (Authentik), users, payments (Lydia)
    |-> social-service:3014    (NestJS)     Posts, reels, lives, forms, bookings, channels, associations
    `-> frontend-ssr:3000      (SvelteKit)  Server-rendered pages (adapter-node)

Service to service:  caller ──> mesh:<port> (nginx) ──> chat-delivery | core | social

Infrastructure: PostgreSQL · Redis · Garage · garage-live (live segments, never backed up)
```

> In production, TLS terminates at the edge in front of Nginx. A second, complete estate serves
> `dev.canari-emse.fr` (the compose project `canari-dev`, with its own network, volumes and secrets);
> see [dev-environment](docs/wiki/infrastructure/dev-environment.md).

## Quick start

### Prerequisites

- Docker + Docker Compose
- Node.js 24+, [Bun](https://bun.sh/), [Rust ≥ 1.97](https://rustup.rs/)
- `make`

`make install` also installs `wasm-pack` (pinned, via `scripts/install-wasm-pack.sh`) and generates
the MLS WASM bindings and the protobuf module. Both are build artefacts and are not in git, so a
fresh clone needs that step before `bun run dev` - `cd frontend && bun run generate` re-runs it
alone after a change to `mls-core/`, `mls-wasm/` or `libs/proto/canari.proto`.

### Setup

```bash
git clone https://github.com/emse-students/canari.git
cd canari

# Generate environment files with random secrets
./scripts/setup-env.sh

# Install all dependencies
make install

# Start all Docker services
make run-services

# In another terminal: start the frontend with HMR
cd frontend && bun run dev
# → http://localhost:1420
```

### Local URLs

| Service | URL |
|---|---|
| Frontend (dev) | http://localhost:1420 |
| Chat Gateway (WS) | ws://localhost:3000 |
| Chat Delivery | http://localhost:3010 |
| Media Service | http://localhost:3011 |
| Core Service | http://localhost:3012 |
| Social Service | http://localhost:3014 |
| Garage S3 API | http://localhost:9000 |

## Commands

```bash
# Testing
make test              # All tests (Rust + NestJS + Vitest)
make test-gateway      # chat-gateway only
make test-frontend     # Frontend (Vitest)
make run-ci            # Full CI pipeline locally

# Build
make build-frontend    # WASM + SvelteKit bundle

# Services
make run-services      # Start Docker containers
make reload-services   # Restart
make reset-services    # Restart + wipe databases

# Code quality (frontend)
cd frontend
bun run check          # svelte-check (0 errors required)
bun run lint           # oxlint + oxvelte
bun run lint:fix       # the same, auto-fixing what can be
bun run format         # oxfmt (NOT prettier - this repo has no prettier config)

# Rust (from any crate)
cargo clippy
cargo test
```

## Documentation

### Technical

All technical documentation lives in [`docs/wiki/`](docs/wiki/index.md) - English, LLM-oriented, organized by feature and module.

| Page | Contents |
|---|---|
| [Architecture](docs/wiki/architecture.md) | Service topology, Nginx routing, auth flow |
| [Glossary](docs/wiki/glossary.md) | Acronyms and terminology |
| [MLS protocol](docs/wiki/protocols/mls-protocol.md) | RFC 9420, epochs, forward secrecy |
| [API surface](docs/wiki/protocols/api-surface.md) | Full endpoint inventory |
| [WebSocket protocol](docs/wiki/protocols/websocket-protocol.md) | Protobuf wire format |
| [Development](docs/wiki/development.md) | Local setup, Makefile, pre-commit hooks |
| [CI/CD](docs/wiki/cicd.md) | GitHub Actions, mobile builds, releases |

### User guide

French-language user documentation is in [`docs/user-guide/`](docs/user-guide/index.md):

| Page | Audience |
|---|---|
| [Member](docs/user-guide/membre.md) | Students and staff using Canari |
| [Association manager](docs/user-guide/responsable-association.md) | Club secretaries, treasurers, presidents |
| [Administrator](docs/user-guide/administrateur.md) | Platform administrators |
| [Getting started (French)](docs/user-guide/prise-en-main/index.md) | New contributors: what Canari is, its architecture, encryption, where things are |
| [Handover guide (French)](docs/user-guide/passation.md) | The yearly change of maintainers |

## Tech stack

| Layer | Technologies |
|---|---|
| **Frontend** | SvelteKit 5 · Svelte 5 (runes) · TailwindCSS 4 · Tauri 2 · Paraglide i18n |
| **MLS client** | Rust (OpenMLS) → WASM · ChaCha20-Poly1305 · Argon2 |
| **Gateway** | Rust · Axum · Tokio · Redis pub/sub |
| **SFU** | Rust · webrtc-rs · Axum · Cloudflare TURN |
| **Backend services** | NestJS 12 · TypeORM · Node.js 24 |
| **Data stores** | PostgreSQL · Redis · Garage · garage-live (live segments) |
| **Auth** | Authentik (OIDC) · JWT HS256 · HttpOnly cookies |
| **DevOps** | Docker · GitHub Actions · Nginx · Cloudflare Tunnel |

## Repository structure

```
canari/
├── apps/
│   ├── chat-gateway/          # WebSocket gateway (Rust, port 3000)
│   ├── call-service/          # WebRTC SFU (Rust, port 3004)
│   ├── chat-delivery-service/ # MLS API + push (NestJS, port 3010)
│   ├── media-service/         # Encrypted blobs (NestJS, port 3011)
│   ├── core-service/          # Auth + users + payments (NestJS, port 3012)
│   └── social-service/        # Posts + channels + forms (NestJS, port 3014)
├── frontend/
│   ├── src/                   # SvelteKit app
│   ├── mls-core/              # Shared Rust MLS logic
│   ├── mls-wasm/              # WASM bindings (wasm-bindgen)
│   └── src-tauri/             # Tauri 2 native app
├── libs/
│   └── proto/                 # Protobuf schema (canari.proto)
├── infrastructure/
│   ├── local/                 # Docker Compose & Dockerfiles (dev)
│   ├── docker-compose.prod.yml
│   ├── docker-compose.dev.yml
│   ├── backup/                # Backup scripts & systemd units
│   └── authentik/             # Authentik OIDC stack
├── scripts/                   # Setup, deployment, utilities
├── docs/
│   ├── wiki/                  # Technical documentation (English)
│   └── user-guide/            # User-facing documentation (French)
├── CHANGELOG.md
├── CONTRIBUTING.md
├── SECURITY.md
└── Makefile
```

## CI/CD

**A pull request and a merge run CI, and nothing else. Deployment happens when a RELEASE is
published - never at a push.**

| Event | What happens |
|---|---|
| a pull request to `main`, and again at merge | **CI** - `cargo clippy`, `cargo test`, `oxlint`, `oxvelte`, `svelte-check`, `vitest`. Nothing is built for a registry, nothing is deployed, nothing is published. |
| release `vX.Y.Z-alpha.N` | the version bump, then **CD** - WASM + SvelteKit + 6 Docker images to `ghcr.io/emse-students/canari/*`, deployed to `dev.canari-emse.fr` and shipped to the store TESTER programmes |
| release `vX.Y.Z` | the same build, deployed to **production** and shipped to the stores |

Which of the two a release is comes from the version itself: a hyphen in it is what makes it a
pre-release, read that way by CD and by `scripts/bump-app-version.sh`. For server bootstrap, see
[`infrastructure/MIGRATION.md`](infrastructure/MIGRATION.md).

## Contributing

[`CONTRIBUTING.md`](CONTRIBUTING.md) (in French) is the guide: what to do in five minutes, the path of a change, what to check when an AI wrote it, what each hook refusal means. Quick reference:

```bash
git switch -c fix/short-description    # `main` is protected - no direct push
git commit -m "fix: description"       # conventional commits; the hook formats the staged files
git push -u origin HEAD && gh pr create --draft
gh pr ready                            # when CI passed is green and you are happy with it
# the owner's account and Dependabot arm themselves; every other author puts the `ready-to-merge`
# label on; with a maintainer's approval of the last commit and `CI passed` green, GitHub squash-merges.
```

Release history is in [`CHANGELOG.md`](CHANGELOG.md), condensed. The full account behind each entry,
and every release up to and including v0.13.1, is in the git history (`git show 7262bd09f7:docs/changelog-archive.md`).

## License

Canari is distributed under the [**PolyForm Noncommercial License 1.0.0**](LICENSE).

- **Non-commercial use**: freely use, copy, modify, and redistribute for non-commercial purposes
  (education, research, associative projects, personal use, educational institutions).
- **Attribution required**: any copy or redistribution must retain the `Required Notice` from
  the [`LICENSE`](LICENSE) file (author + repository link).
- **Commercial use**: prohibited without a separate license agreement with the authors.

This is a source-available license, not an OSI-approved open-source license.
