.PHONY: garage-reset local-stack-up apply-local-migrations seed-local-spaces lint-ci-scripts check-services all install install-node install-bun install-rust install-oxvelte install-wasm-pack install-frontend install-services install-hooks setup-env setup-env-prod local-env production production-check build-frontend reload-services test test-gateway test-history test-frontend test-android test-harness test-ci-scripts test-migration-baseline test-migration-baseline-postgres bench-mls clean run-ci lint-frontend

# Cible par défaut : installation complète et déploiement LOCAL
.DEFAULT_GOAL := all

all: install install-hooks build-frontend reload-services
	@echo ""
	@echo "${BOLD}${GREEN}🎉 INSTALLATION COMPLÈTE TERMINÉE (DEV LOCAL)${RESET}"
	@echo "---------------------------------------------------"
	@echo "${GREEN}✅ Dépendances installées${RESET}"
	@echo "${GREEN}✅ Git hooks configurés${RESET}"
	@echo "${GREEN}✅ Frontend buildé${RESET}"
	@echo "${GREEN}✅ Services Docker rechargés${RESET}"
	@echo "---------------------------------------------------"
	@echo ""

# ── Déploiement Production ────────────────────────────────────────────────────
production: production-check
	@echo ""
	@echo "${BOLD}${BLUE}🚀 DÉPLOIEMENT PRODUCTION${RESET}"
	@echo "---------------------------------------------------"

ifeq ($(OS),Windows_NT)
	@powershell -NoProfile -Command "$$u=(Get-Content infrastructure/.env | Where-Object { $$_.ToString() -match '^GHCR_USERNAME=' } | Select-Object -First 1) -replace '^GHCR_USERNAME=', ''; $$t=(Get-Content infrastructure/.env | Where-Object { $$_.ToString() -match '^GHCR_TOKEN=' } | Select-Object -First 1) -replace '^GHCR_TOKEN=', ''; if (-not [string]::IsNullOrWhiteSpace($$u) -and -not [string]::IsNullOrWhiteSpace($$t)) { $$t | docker login ghcr.io -u $$u --password-stdin | Out-Null; Write-Host '${GREEN}✅ Auth GHCR OK${RESET}' } else { Write-Host '${YELLOW}⚠️  GHCR_USERNAME/GHCR_TOKEN absents dans infrastructure/.env (pull public/local only)${RESET}' }"
else
	@GHCR_U=$$(grep -E '^GHCR_USERNAME=' infrastructure/.env | cut -d= -f2 || true); \
	GHCR_T=$$(grep -E '^GHCR_TOKEN=' infrastructure/.env | cut -d= -f2 || true); \
	if [ -n "$$GHCR_U" ] && [ -n "$$GHCR_T" ]; then \
		echo "$$GHCR_T" | docker login ghcr.io -u "$$GHCR_U" --password-stdin >/dev/null; \
		echo "${GREEN}✅ Auth GHCR OK${RESET}"; \
	else \
		echo "${YELLOW}⚠️  GHCR_USERNAME/GHCR_TOKEN absents dans infrastructure/.env (pull public/local only)${RESET}"; \
	fi
endif

	@echo "${BLUE}📥 Pulling Docker images from GHCR…${RESET}"
	@docker compose -f infrastructure/docker-compose.prod.yml pull || \
		echo "${YELLOW}⚠️  Pull partiel/échoué - tentative de démarrage avec images locales disponibles${RESET}"
	@echo "${BLUE}🛑 Stopping existing containers…${RESET}"
	@docker compose -f infrastructure/docker-compose.prod.yml down --remove-orphans
	@echo "${BLUE}🚀 Starting production services…${RESET}"
	@docker compose -f infrastructure/docker-compose.prod.yml up -d --remove-orphans
	@echo ""
	@echo "${BOLD}${GREEN}✅ DÉPLOIEMENT PRODUCTION TERMINÉ${RESET}"
	@echo "---------------------------------------------------"
	@echo "${GREEN}✅ Configuration validée${RESET}"
	@echo "${GREEN}✅ Images Docker pullées${RESET}"
	@echo "${GREEN}✅ Services démarrés${RESET}"
	@echo "---------------------------------------------------"
	@echo ""
	@echo "${YELLOW}🔍 Vérifier les services :${RESET}"
	@echo "  docker compose -f infrastructure/docker-compose.prod.yml ps"
	@echo ""
	@echo "${YELLOW}📋 Voir les logs :${RESET}"
	@echo "  docker compose -f infrastructure/docker-compose.prod.yml logs -f"
	@echo ""

production-check:
	@echo "${BLUE}🔍 Vérification de la configuration production…${RESET}"

ifeq ($(OS),Windows_NT)
	@if not exist infrastructure\.env ( \
		echo "${YELLOW}⚠️  infrastructure/.env manquant - création depuis le template${RESET}" & \
		powershell -NoProfile -ExecutionPolicy Bypass -File scripts/setup-env.ps1 -Prod & \
		echo "${YELLOW}⚠️  Éditez infrastructure/.env (POSTGRES_PASSWORD, DOMAIN…) puis relancez.${RESET}" & \
		exit /b 1 \
	)
	@powershell -NoProfile -Command "$$prefix = (Get-Content infrastructure/.env | Where-Object { $$_.ToString() -match '^IMAGE_PREFIX=' } | Select-Object -First 1) -replace '^IMAGE_PREFIX=', ''; if ([string]::IsNullOrWhiteSpace($$prefix) -or $$prefix -eq 'your-github-org/canari') { if (Select-String -Path infrastructure/.env -Pattern '^IMAGE_PREFIX=' -Quiet) { (Get-Content infrastructure/.env) -replace '^IMAGE_PREFIX=.*', 'IMAGE_PREFIX=emse-students/canari' | Set-Content infrastructure/.env } else { Add-Content infrastructure/.env 'IMAGE_PREFIX=emse-students/canari' }; Write-Host '${YELLOW}⚠️  IMAGE_PREFIX corrigé vers emse-students/canari${RESET}' }"
	@powershell -NoProfile -Command "$$jwt = (Get-Content infrastructure/.env | Where-Object { $$_.ToString() -match '^JWT_SECRET=' } | Select-Object -First 1) -replace '^JWT_SECRET=', ''; if ([string]::IsNullOrWhiteSpace($$jwt) -or $$jwt -eq 'your-secret-jwt-key-here-change-me') { Write-Host '${RED}❌ JWT_SECRET non configuré dans infrastructure/.env${RESET}'; Write-Host '${BLUE}Générez-en un : openssl rand -hex 32${RESET}'; exit 1 }"
	@powershell -NoProfile -Command "if (Select-String -Path infrastructure/.env -Pattern '^POSTGRES_PASSWORD=change-me-strong-password' -Quiet) { Write-Host '${YELLOW}⚠️  Changez POSTGRES_PASSWORD dans infrastructure/.env${RESET}' }"
	@echo "${GREEN}✅ Configuration validée${RESET}"
else
	@if [ ! -f infrastructure/.env ]; then \
		echo "${YELLOW}⚠️  infrastructure/.env manquant - création depuis le template${RESET}"; \
		chmod +x scripts/setup-env.sh; \
		./scripts/setup-env.sh --prod; \
		echo ""; \
		echo "${YELLOW}⚠️  Éditez infrastructure/.env (POSTGRES_PASSWORD, DOMAIN…) puis relancez.${RESET}"; \
		exit 1; \
	fi
	@PREFIX=$$(grep -E '^IMAGE_PREFIX=' infrastructure/.env | cut -d= -f2 || true); \
	if [ -z "$$PREFIX" ] || [ "$$PREFIX" = "your-github-org/canari" ]; then \
		if grep -q '^IMAGE_PREFIX=' infrastructure/.env; then \
			sed -i.bak 's|^IMAGE_PREFIX=.*|IMAGE_PREFIX=emse-students/canari|' infrastructure/.env; \
			rm -f infrastructure/.env.bak; \
		else \
			echo 'IMAGE_PREFIX=emse-students/canari' >> infrastructure/.env; \
		fi; \
		echo "${YELLOW}⚠️  IMAGE_PREFIX corrigé vers emse-students/canari${RESET}"; \
	fi
	@JWT=$$(grep -E '^JWT_SECRET=' infrastructure/.env | cut -d= -f2 || true); \
	if [ -z "$$JWT" ] || [ "$$JWT" = "your-secret-jwt-key-here-change-me" ]; then \
		echo "${RED}❌ JWT_SECRET non configuré dans infrastructure/.env${RESET}"; \
		echo "${BLUE}Générez-en un : openssl rand -hex 32${RESET}"; \
		exit 1; \
	fi
	@if grep -q '^POSTGRES_PASSWORD=change-me-strong-password' infrastructure/.env; then \
		echo "${YELLOW}⚠️  Changez POSTGRES_PASSWORD dans infrastructure/.env${RESET}"; \
	fi
	@echo "${GREEN}✅ Configuration validée${RESET}"
endif

# Note: le frontend est servi par le container Docker nginx (infrastructure/local/Dockerfile.frontend)
# HTTPS est géré par Cloudflare Tunnel. Pas de nginx externe.

# Détection de l'OS pour la compatibilité
ifeq ($(OS),Windows_NT)
    # Windows
    GREEN :=
    RED :=
    BLUE :=
    BOLD :=
    RESET :=
    CHECK_CMD := where
    NULL_DEV := NUL
    # Sur Windows avec cmd.exe, les structures conditionnelles complexes dans une ligne sont difficiles
    # On simplifie pour utiliser cargo test directement
    RUST_TEST_CMD := cargo test
else
    # Linux / MacOS
    GREEN := $(shell tput -Txterm setaf 2)
    RED := $(shell tput -Txterm setaf 1)
    BLUE := $(shell tput -Txterm setaf 4)
    BOLD := $(shell tput -Txterm bold)
    RESET := $(shell tput -Txterm sgr0)
    CHECK_CMD := command -v
    NULL_DEV := /dev/null
    # Commande avec vérification de coverage
    RUST_TEST_CMD := if command -v cargo-tarpaulin >/dev/null; then \
        echo "   (Coverage enabled via cargo-tarpaulin)"; \
        cargo tarpaulin --out Xml --output-dir coverage; \
    else \
        cargo test; \
    fi
endif

# ── Installation des dépendances ──────────────────────────────────────────────
install: install-node install-bun install-rust install-oxvelte install-wasm-pack install-frontend install-services

# node WITHOUT npm. bun is this repository's package manager everywhere; node survives only as
# the runtime jest needs (see test-history), and `node --run` executes package.json scripts with
# no package manager at all. Checking for npm would fail a machine perfectly able to build and
# test this repo.
ifeq ($(OS),Windows_NT)
install-node:
	@echo "${BLUE}ℹ️ Node.js auto-install skipped on Windows${RESET}"
	@echo "${BLUE}ℹ️ Install manually from: https://nodejs.org/${RESET}"

install-bun:
	@echo "${BLUE}ℹ️ Bun auto-install skipped on Windows${RESET}"
	@echo "${BLUE}ℹ️ Install manually if needed: https://bun.sh/docs/installation${RESET}"

install-rust:
	@echo "${BLUE}ℹ️ Rust auto-install skipped on Windows${RESET}"
	@echo "${BLUE}ℹ️ Install manually from: https://rustup.rs/${RESET}"

install-wasm-pack:
	@echo "${BLUE}ℹ️ wasm-pack auto-install skipped on Windows${RESET}"
	@echo "${BLUE}ℹ️ Install manually, PINNED to the version CI uses: cargo install wasm-pack --locked --version 0.15.0${RESET}"
else
install-node:
	@echo "${BLUE}📦 Checking Node.js installation (runtime for jest only)…${RESET}"
	@if command -v node >/dev/null 2>&1; then \
		echo "${GREEN}✅ Node.js already installed: $$(node --version)${RESET}"; \
	else \
		echo "${BLUE}⬇️ Installing Node.js via nvm…${RESET}"; \
		if [ ! -d "$$HOME/.nvm" ]; then \
			curl -o- https://raw.githubusercontent.com/nvm-sh/nvm/v0.40.1/install.sh | bash; \
			export NVM_DIR="$$HOME/.nvm"; \
			[ -s "$$NVM_DIR/nvm.sh" ] && \. "$$NVM_DIR/nvm.sh"; \
		else \
			export NVM_DIR="$$HOME/.nvm"; \
			[ -s "$$NVM_DIR/nvm.sh" ] && \. "$$NVM_DIR/nvm.sh"; \
		fi; \
		nvm install --lts; \
		nvm use --lts; \
		echo "${YELLOW}⚠ Open a new shell or run: source ~/.bashrc${RESET}"; \
	fi

install-bun:
	@echo "${BLUE}📦 Checking Bun installation…${RESET}"
	@if command -v bun >/dev/null 2>&1; then \
		echo "${GREEN}✅ Bun already installed: $$(bun --version)${RESET}"; \
	else \
		echo "${BLUE}⬇️ Installing Bun…${RESET}"; \
		curl -fsSL https://bun.sh/install | bash; \
		echo "${YELLOW}⚠ Open a new shell or run: export PATH=\"$$HOME/.bun/bin:$$PATH\"${RESET}"; \
	fi

install-rust:
	@echo "${BLUE}📦 Checking Rust/cargo installation…${RESET}"
	@if command -v cargo >/dev/null 2>&1 && command -v rustc >/dev/null 2>&1; then \
		echo "${GREEN}✅ Rust already installed: $$(rustc --version)${RESET}"; \
		echo "${GREEN}✅ cargo already installed: $$(cargo --version)${RESET}"; \
		rust_version=$$(rustc --version | sed -E 's/rustc ([0-9]+\.[0-9]+\.[0-9]+).*/\1/'); \
		if [ "$$(printf '%s\n%s\n' '1.97.0' "$$rust_version" | sort -V | sed -n 1p)" != "1.97.0" ]; then \
			echo "${YELLOW}⚠ Rust >= 1.97.0 required (oxvelte). Run: rustup update stable${RESET}"; \
		fi; \
	else \
		echo "${BLUE}⬇️ Installing Rust via rustup…${RESET}"; \
		curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh -s -- -y --default-toolchain 1.97.0; \
		. "$$HOME/.cargo/env"; \
		rustup target add wasm32-unknown-unknown; \
		echo "${YELLOW}⚠ Open a new shell or run: source ~/.cargo/env${RESET}"; \
	fi

install-oxvelte:
	@echo "${BLUE}📦 Checking oxvelte installation…${RESET}"
	@sh ./scripts/install-oxvelte.sh

install-wasm-pack:
	@echo "${BLUE}📦 Checking wasm-pack installation…${RESET}"
	@./scripts/install-wasm-pack.sh
endif

install-frontend:
	@echo "${BLUE}📦 Installing frontend dependencies…${RESET}"
	@cd frontend && bun install --frozen-lockfile
	@echo "${BLUE}🔄 Running svelte-kit sync…${RESET}"
	@cd frontend && bunx svelte-kit sync
	@echo "${BLUE}🔄 Generating WASM + protobuf bindings…${RESET}"
	@cd frontend && bun run generate
	@echo "${BLUE}🔄 Writing the plan page (gitignored, docs/wiki/cicd.md)…${RESET}"
	@bun tools/backlog-plan/plan.mjs
	@echo "${GREEN}✅ Frontend prêt${RESET}"

install-services:
	@echo "📦 Installing core-service…"
	@cd apps/core-service && bun install --frozen-lockfile
	@echo "📦 Installing social-service…"
	@cd apps/social-service && bun install --frozen-lockfile
	@echo "📦 Installing chat-delivery-service…"
	@cd apps/chat-delivery-service && bun install --frozen-lockfile
	@echo "📦 Installing media-service…"
	@cd apps/media-service && bun install --frozen-lockfile
	@echo "✅ Services Node.js prêts"

# One installer. The four-branch ladder this replaces (bun, then $$HOME/.bun/bin/bun,
# then npm, then nvm+npm) resolved a DIFFERENT dependency tree per branch for the same
# directory - and the npm branches ignored the committed bun.lock entirely, so
# `make install` handed you a frontend unrelated to what CI builds. Which branch fired
# was invisible. If bun is missing, that is the thing to fix, not to route around.
install-hooks:
	@echo "${BLUE}🪝 Installing Git hooks via Husky…${RESET}"
	@cd frontend && bun install --frozen-lockfile
	@bun tools/backlog-plan/plan.mjs
	@echo "${GREEN}✅ Git hooks configurés${RESET}"

# ── Environment & Secrets Management ──────────────────────────────────────────
# Développement : crée frontend/.env + infrastructure/.env avec secrets générés
setup-env:
	@chmod +x scripts/setup-env.sh
	@./scripts/setup-env.sh

# Production : crée uniquement infrastructure/.env (frontend/.env ignoré en prod)
setup-env-prod:
	@chmod +x scripts/setup-env.sh
	@./scripts/setup-env.sh --prod

# ── Local mirroring production (décidé avec l'utilisateur le 2026-09-02) ──────
# `setup-env` ci-dessus fabrique un environnement local avec des secrets GÉNÉRÉS : aucun tiers ne
# répond (ni Lydia, ni FCM, ni MiGallery, ni Authentik). `local-env` fait l'autre chose : il
# reprend les identifiants tiers de la PRODUCTION, régénère les secrets d'authentification, et
# localise la topologie. Les deux sont légitimes ; celui-ci sert à développer contre le vrai monde.
#
# Le snapshot passe par un fichier temporaire hors du dépôt, jamais par le transcript.
local-env:
	@echo "${BLUE}🔐 Fabrication de infrastructure/.env + frontend/.env depuis la production…${RESET}"
	@snap=$$(mktemp "$${TMPDIR:-/tmp}/canari-prod-env.XXXXXX"); \
	  trap 'rm -f "$$snap"' EXIT; \
	  ssh=$${CANARI_SSH:-$$([ -x /c/WINDOWS/System32/OpenSSH/ssh.exe ] && echo /c/WINDOWS/System32/OpenSSH/ssh.exe || echo ssh)}; \
	  "$$ssh" -o ConnectTimeout=30 -o BatchMode=yes canari 'cat /home/canari/canari/infrastructure/.env' > "$$snap"; \
	  ./infrastructure/local/env-from-prod.sh "$$snap"
	@echo "${GREEN}✅ .env locaux écrits${RESET}"

# Cible principale
test: test-gateway test-history test-frontend test-harness test-ci-scripts
	@echo ""
	@echo "${BOLD}📊 BILAN DES TESTS${RESET}"
	@echo "---------------------------------------------------"
	@echo "${GREEN}✅ Chat Gateway (Rust)     : PASS${RESET}"
	@echo "${GREEN}✅ Delivery Service (TS)   : PASS${RESET}"
	@echo "${GREEN}✅ Frontend (Vitest)       : PASS${RESET}"
	@echo "${GREEN}✅ Harness self-tests      : PASS${RESET}"
	@echo "---------------------------------------------------"
	@echo ""

# Tests frontend (Vitest - logique de création de conversations)
test-frontend:
	@echo "${BLUE}🧪 Testing Frontend conversation logic…${RESET}"
	@cd frontend && bun run test
	@echo "${GREEN}✅ Frontend tests OK${RESET}"

# Harness self-tests - the three assertions the campaign rig makes about ITSELF.
#
# None of these touches a browser, a phone or production: they are pure assertions over the rig's own
# rules, which is why they belong in `make test` rather than in a phase. All three existed and were
# invoked by NOTHING until 2026-08-22 - mentioned in the wiki, run by hand, and therefore run never.
#
# `classify-selftest` and `srvclassify-selftest` pin every log-classification rule against a line it
# must and must not match; a rule that matches too much has no symptom on a live window, so without
# these a widened pattern silently stops reporting. `checks-selftest` asserts that every phase
# DECLARES the devices its scripts actually drive - the fault that left MUT-18 skipping on every run
# it was ever asked for, blaming the cable instead of a list one file away.
# THE SELF-TESTS FOR THE AUTOMATION ITSELF. `.github/scripts/` decides which dependency updates
# merge with nobody watching, so the predicate behind that decision is tested like any other logic -
# on the inputs a live run never produces, which are the ones that fail closed.
# THE LINT CI RUNS AND THIS MACHINE DID NOT, WHICH IS WHY A PULL REQUEST FOUND IT (2026-09-04).
# `ci.yml` shellchecks exactly this file set and treats even an INFO finding as a failure; nothing
# here ran it, so a self-test file that passed all 19 of its own assertions was refused by the gate
# for `A && B || C` and for a backtick inside a single-quoted string. shellcheck is a single static
# binary and every developer machine that has one can answer this in a second - a gate reachable
# only from a runner is a gate discovered by a red pull request. Skipped with a NAMED line when the
# binary is absent, never silently: a lint that quietly does not run is worse than no lint.
# FILES=<paths> narrows the run to those of them that CI lints - the commit tier passes the staged
# scripts (`local-ci.sh shellcheck`); `-x` still follows what they source. The push lints them all.
lint-ci-scripts:
	@echo "${BLUE}🧹 shellcheck (the same file set as ci.yml)…${RESET}"
	@set -- $(if $(FILES),$(filter $(FILES),$(wildcard $(CI_SHELL_SCRIPTS))),$(CI_SHELL_SCRIPTS)); \
	if [ $$# -eq 0 ]; then echo "none of the staged scripts is in the set CI lints"; \
	elif command -v shellcheck >/dev/null 2>&1; then shellcheck -x "$$@"; \
	else echo "${YELLOW}⚠️  shellcheck absent - CI WILL still run it, at the version in .shellcheck-version ($$(tr -d '[:space:]' < .shellcheck-version)). winget install koalaman.shellcheck${RESET}"; fi

# The shell scripts CI lints, the ONE list here: shellcheck-scope.test.mjs compares it to ci.yml's.
CI_SHELL_SCRIPTS = .github/scripts/*.sh .github/scripts/lib/*.sh .github/scripts/tests/*.sh .github/scripts/tests/rolling-fixture/*.sh infrastructure/dev/*.sh infrastructure/deploy/*.sh infrastructure/local/*.sh infrastructure/backup/*.sh infrastructure/lib/*.sh infrastructure/egress-probe/*.sh infrastructure/authentik/*.sh scripts/*.sh

test-ci-scripts: lint-ci-scripts
	@echo "${BLUE}🧪 CI script self-tests…${RESET}"
	@bash .github/scripts/tests/ceiling.test.sh
	@bash .github/scripts/tests/apt-install.test.sh
	@bash .github/scripts/tests/workflow-expressions.test.sh
	@bun .github/scripts/tests/workflow-yaml-parses.test.mjs
	@bun .github/scripts/tests/messages-no-duplicate-keys.test.mjs
	@bun .github/scripts/tests/upload-ticket-route.test.mjs
	@bun .github/scripts/tests/action-pins.test.mjs
	@bun .github/scripts/tests/app-token-permissions.test.mjs
	@bun .github/scripts/tests/image-digest-pins.test.mjs
	@bun .github/scripts/tests/ecosystem-shape-vendored.test.mjs
	@bun .github/scripts/tests/secret-levels.test.mjs
	@bun .github/scripts/tests/no-long-dashes.test.mjs
	@bun .github/scripts/tests/campus-grid-parity.test.mjs
	@bun .github/scripts/tests/campus-grid-deploy-order.test.mjs
	@bun .github/scripts/tests/request-body-leaves-copies.test.mjs
	@bun .github/scripts/tests/packed-body-copies.test.mjs
	@bash .github/scripts/tests/compose-wiring.test.sh
	@bash .github/scripts/tests/compose-logging.test.sh
	@bun .github/scripts/tests/compose-memory-limits.test.mjs
	@bash .github/scripts/tests/authentik-compose-params.test.sh
	@bash .github/scripts/tests/hand-copy-drift.test.sh
	@bash .github/scripts/tests/apply-blueprints-deadlock-retry.test.sh
	@bun .github/scripts/tests/image-user.test.mjs
	@bun .github/scripts/tests/social-service-tz.test.mjs
	@bun .github/scripts/tests/image-prod-deps.test.mjs
	@bun .github/scripts/tests/route-params-wired.test.mjs
	@bun .github/scripts/tests/route-callers.test.mjs
	@bun .github/scripts/tests/brand-css-alignment.test.mjs
	@bun test tools/miconnect-layout
	@bash .github/scripts/tests/miconnect-scope.test.sh
	@bash .github/scripts/tests/log-retention.test.sh
	@bash .github/scripts/tests/resolver-report.test.sh
	@bash .github/scripts/tests/upstream-reachability-report.test.sh
	@bash .github/scripts/tests/upstream-issues.test.sh
	@bash .github/scripts/tests/deployed-image-issues.test.sh
	@bash .github/scripts/tests/upstream-monitor-freshness.test.sh
	@bash .github/scripts/tests/local-copy-guards.test.sh
	@bash .github/scripts/tests/maintainer-approval.test.sh
	@bash .github/scripts/tests/local-ci.test.sh
	@bash .github/scripts/tests/machine-slot.test.sh
	@bun .github/scripts/tests/slot-capacity.test.mjs
	@bun .github/scripts/tests/artifact-cache.test.mjs
	@bash .github/scripts/tests/dev-reset-guards.test.sh
	@bun test ./tools/dev-seed/
	@bun test ./tools/play-vitals/
	@bun test ./tools/ios-device/
	@cd libs/handoff && bun install --frozen-lockfile --silent && bun test
	@cd libs/leave-in-app-browser && bun test
	@bun libs/leave-in-app-browser/generate.ts --check
	@bash .github/scripts/tests/dev-gap.test.sh
	@bash .github/scripts/tests/deploy-env.test.sh
	@bash .github/scripts/tests/env-from-prod.test.sh
	@bash .github/scripts/tests/deploy-migrations.test.sh
	@bash .github/scripts/tests/migration-baseline-runner.test.sh
	@bash .github/scripts/tests/migration-baseline-postgres.test.sh
	@bash .github/scripts/tests/local-migrations.test.sh
	@bun .github/scripts/tests/local-migrations.test.mjs
	@bun .github/scripts/tests/local-spaces-seed.test.mjs
	@bun .github/scripts/tests/migration-numbers.test.mjs
	@bun .github/scripts/tests/migration-drop-column.test.mjs
	@bash .github/scripts/tests/deploy-registry-retry.test.sh
	@bash .github/scripts/tests/deploy-replace.test.sh
	@bash .github/scripts/tests/canari-housekeeping.test.sh
	@bun .github/scripts/tests/canari-prune-scope.test.mjs
	@if [ "$$(docker info --format '{{.OperatingSystem}}' 2>/dev/null)" = "Docker Desktop" ]; then \
	echo "deploy-rolling.test.sh: NOT RUN under Docker Desktop - it measures a Linux engine's reload timing and fails here on it; CI runs it (docs/wiki/cicd.md#checks-at-commit-at-push-and-in-ci-only)"; \
	else bash .github/scripts/tests/deploy-rolling.test.sh; fi
	@bash .github/scripts/tests/dependency-ceiling.test.sh
	@bash .github/scripts/tests/mls-forward-compat.test.sh
	@bash .github/scripts/tests/android-scope.test.sh
	@bash .github/scripts/tests/visual-scope.test.sh
	@bash .github/scripts/tests/visual-diff-pictures.test.sh
	@bun .github/scripts/tests/changes-outputs.test.mjs
	@bun .github/scripts/tests/ci-passed-gate.test.mjs
	@bun .github/scripts/tests/no-self-hosted-ci.test.mjs
	@bash .github/scripts/tests/ci-base.test.sh
	@bun .github/scripts/tests/gradle-cache-key.test.mjs
	@bun .github/scripts/tests/smoke-login.test.mjs
	@bun .github/scripts/tests/ssr-routes.test.mjs
	@bun .github/scripts/tests/news-gate.test.mjs
	@bash .github/scripts/tests/dependabot-cargo-reach.test.sh
	@bash .github/scripts/tests/cargo-blocked-update-report.test.sh
	@bash .github/scripts/tests/cargo-lock-refresh.test.sh
	@bash .github/scripts/tests/vendored-upstream-report.test.sh
	@bash .github/scripts/tests/arm-auto-merge-app.test.sh
	@bun .github/scripts/tests/app-token-environment.test.mjs
	@bash .github/scripts/tests/github-alerts-report.test.sh
	@bash .github/scripts/tests/sibling-arming-bypass.test.sh
	@bash .github/scripts/tests/release-ref-rulesets.test.sh
	@bash .github/scripts/tests/bump-version.test.sh
	@bash .github/scripts/tests/bump-staging.test.sh
	@bash .github/scripts/tests/release-preflight.test.sh
	@bash .github/scripts/tests/land-release.test.sh
	@bash .github/scripts/tests/server-release-trigger.test.sh
	@bash .github/scripts/tests/server-release-issue.test.sh
	@bash .github/scripts/tests/server-release-deploy.test.sh
	@bash .github/scripts/tests/backend-url.test.sh
	@bash .github/scripts/tests/native-frontend-env.test.sh
	@bash .github/scripts/tests/desktop-collect.test.sh
	@bash .github/scripts/tests/desktop-update-manifest.test.sh
	@bash .github/scripts/tests/desktop-stable-aliases.test.sh
	@bash .github/scripts/tests/desktop-signing.test.sh
	@bun .github/scripts/tests/desktop-arm.test.mjs
	@bun .github/scripts/tests/desktop-origin.test.mjs
	@bun .github/scripts/tests/desktop-keystore.test.mjs
	@bash .github/scripts/tests/release-chain.test.sh
	@bash .github/scripts/tests/release-notes-body.test.sh
	@bash .github/scripts/tests/scheduled.test.sh
	@bash .github/scripts/tests/audit-dependencies.test.sh
	@bash .github/scripts/tests/audit-trees.test.sh
	@bash .github/scripts/tests/stream-json-premise.test.sh
	@bash .github/scripts/tests/ignored-advisories-still-reported.test.sh
	@bash .github/scripts/tests/image-allowlist-retirement.test.sh
	@bash .github/scripts/tests/image-scan-targets.test.sh
	@bash .github/scripts/tests/authentik-release.test.sh
	@bun .github/scripts/tests/image-scan-allowlist.test.mjs
	@bash .github/scripts/tests/host-update-report.test.sh
	@bash .github/scripts/tests/backup-report.test.sh
	@bash .github/scripts/tests/backup-restore-test.test.sh
	@bash .github/scripts/tests/backup-encryption.test.sh
	@bash .github/scripts/tests/backup-recipient-install.test.sh
	@bash .github/scripts/tests/backup-retention.test.sh
	@bash .github/scripts/tests/backup-sources.test.sh
	@bun .github/scripts/tests/no-nul-in-source.test.mjs
	@bun .github/scripts/tests/wry-main-pipe-patch.test.mjs
	@bun .github/scripts/tests/wry-ipc-destroyed-webview.test.mjs
	@bun .github/scripts/tests/android-keyboard-media-hook.test.mjs
	@bun .github/scripts/tests/docs-merge-artefacts.test.mjs
	@bun .github/scripts/tests/line-endings.test.mjs
	@bun .github/scripts/tests/assert-frontend-build.test.mjs
	@bun .github/scripts/tests/paraglide-no-cdn.test.mjs
	@bun .github/scripts/tests/dead-code-ratchet.test.mjs
	@bun .github/scripts/tests/wiki-links.test.mjs
	@bun .github/scripts/tests/docs-private-guard.test.mjs
	@bun .github/scripts/tests/pipefail-early-reader.test.mjs
	@bun .github/scripts/tests/backlog-closed.test.mjs
	@bun .github/scripts/tests/backlog-fragments.test.mjs
	@bun .github/scripts/tests/decisions-one-file-each.test.mjs
	@bun .github/scripts/tests/docs-page-budget.test.mjs
	@bun .github/scripts/tests/docs-citations.test.mjs
	@bun .github/scripts/tests/backlog-plan.test.mjs
	@bun .github/scripts/tests/moderation-grid-parity.test.mjs
	@bun .github/scripts/tests/static-headers.test.mjs
	@bun .github/scripts/tests/static-compression.test.mjs
	@bun .github/scripts/tests/adminer-route.test.mjs
	@bun .github/scripts/tests/access-log-redaction.test.mjs
	@bun .github/scripts/tests/api-error-cors.test.mjs
	@bun .github/scripts/tests/nginx-body-buffer.test.mjs
	@bun .github/scripts/tests/live-segments-route.test.mjs
	@bun .github/scripts/tests/mail-relay-route.test.mjs
	@bun .github/scripts/tests/school-mail-claim.test.mjs
	@bun .github/scripts/tests/miconnect-flow-shell.test.mjs
	@bun .github/scripts/tests/codeql-category.test.mjs
	@bun .github/scripts/tests/declared-duplicates.test.mjs
	@bun .github/scripts/tests/undeclared-duplicates.test.mjs
	@bash .github/scripts/tests/release-shipped.test.sh
	@bun .github/scripts/tests/recipe-covers-tests.test.mjs
	@bun .github/scripts/tests/shellcheck-scope.test.mjs
	@bun .github/scripts/tests/husky-hookspath.test.mjs
	@bun .github/scripts/tests/auth-request-coverage.test.mjs
	@bun .github/scripts/tests/suspension-coverage.test.mjs
	@bun .github/scripts/tests/claude-md-cap.test.mjs
	@bun .github/scripts/tests/control-characters.test.mjs
	@bun .github/scripts/tests/executable-bit.test.mjs
	@bash .github/scripts/tests/android-unit-tests.test.sh
	@bash .github/scripts/tests/android-app-compile.test.sh
	@bash .github/scripts/tests/wait-default-blueprints.test.sh
	@bash .github/scripts/tests/held-blueprints.test.sh
	@bash .github/scripts/tests/bench-observables.test.sh
	@bash .github/scripts/tests/ios-extensions.test.sh
	@bun .github/scripts/tests/ios-compile-job.test.mjs
	@bun .github/scripts/tests/macos-never-started-rerun.test.mjs
	@bash .github/scripts/swift-syntax.sh
	@bash .github/scripts/tests/swift-syntax.test.sh
	@bun .github/scripts/tests/testflight-build-present.test.mjs
	@bun tools/app-store/submit.test.mjs
	@bun tools/store-divergence/divergence.test.mjs
	@bun tools/version-report/lib.test.mjs
	@bun tools/test-inventory/lib.test.mjs
	@bun test tools/store-listings
	@bun test tools/store-screenshots
	@bun test tools/demo-screenshots
	@bun test tools/call-audio-fidelity
	@bun test tools/video-av-sync
	@bun test tools/sfu-e2ee-probe
	@bun test tools/cas-pin-probe
	@bun test tools/transcription-assets
	@bun test tools/web-build-hashes
	@bun test tools/key-package-kind-census
	@bun test tools/chunk-composition
	@bun test tools/seal-count

# THE 158 SCRIPTS THAT PRODUCE EVERY CAMPAIGN VERDICT ARE LINTED HERE, and were linted by nothing at
# all until 2026-09-07. `bun run lint` is scoped to `frontend/`; this recipe ran the self-tests and
# the inventory, and neither has an opinion about the code. Measured that day: 38 warnings, up from
# the 29 the backlog recorded on 2026-09-04 - the drift the entry predicted, invisible because
# nothing was counting. All 38 are gone and this line is why the 39th cannot arrive silently.
# `--deny-warnings` on purpose: a gate that only warns is a gate its reader learns to scroll past.
# THE ANDROID UNIT TESTS, WHICH NOTHING RAN UNTIL 2026-09-10 AND NOTHING COULD RUN IN CI UNTIL THE
# DAY AFTER. `PushDecryptLadderTest.kt` is a JUnit suite over the FCM decrypt ladder. No workflow
# and no target here invoked Gradle, so its five assertions had never executed anywhere; the gate
# that fixed THAT put the suite behind the `:app` module, which no runner can configure, so it was
# skipped or refused every time until the suite moved to its own Kotlin/JVM project.
# EVERYTHING UNDER `tools/` IS LINTED HERE, BECAUSE `bun run lint` IS SCOPED TO `frontend/` AND
# REACHES NONE OF IT. The second line is a DIRECTORY, not a list of directories, and that is the
# whole point: this gate named `cross-client-harness` and `cold-start` and nothing else, so the six
# other directories under `tools/` were linted by nothing at all - among them `app-store`, which is
# what submits to the App Store and inside which a release has now twice been lost, and
# `play-vitals`, the only thing that reads what Google Play sees. Measured 2026-09-17 when the gap
# was found: ONE warning across all six, which is what makes this a line rather than a cleanup -
# and exactly the size the harness entry was at before it drifted to 38.
# *An allowlist's failure mode is an ABSENCE, and an absence is invisible to every review*, so the
# set is DERIVED - lint the tree, exclude the one directory that has its own config, and the next
# tool anybody adds is covered by having been added. A typed list passes on the day somebody writes
# the ninth directory, which is precisely how the six got here.
# The cold-start instruments are in there and worth naming: they run on HARDWARE and so have no
# self-test, but they are the only record of how the launch is measured, and an instrument that had
# stopped parsing would be found with a phone in hand, at the worst possible moment. Linting is the
# half that CAN run without one.
# (A `#` at column 0 ENDS a recipe, which is why this paragraph is here and not beside its line:
# put inside, it truncated the gate and `gate-selftest.mjs` correctly reported an empty one.)
# It needs a JDK and NOTHING ELSE - no Android SDK, no ANDROID_HOME, no tauri toolchain. It stays
# out of `make test` only because a JDK is not something every contributor here has installed;
# `ci.yml` runs it on any change under `android-tests/` or `gen/android/`.
test-android:
	@echo "${BLUE}Android unit tests...${RESET}"
	@bash .github/scripts/android-unit-tests.sh

test-harness:
	@echo "${BLUE}🧪 Harness self-tests…${RESET}"
	@bunx oxlint -c tools/cross-client-harness/.oxlintrc.json --deny-warnings tools/cross-client-harness
	@bunx oxlint -c .oxlintrc.json --deny-warnings --ignore-pattern 'tools/cross-client-harness/**' tools
	@bun test tools/canaquiz-load
	@bun test tools/live-swarm
	@bun tools/cross-client-harness/inventory.mjs --check
	@bun tools/cross-client-harness/archive/rawcheck.mjs
	@bun tools/cross-client-harness/archive/classify-selftest.mjs
	@bun tools/cross-client-harness/archive/srvclassify-selftest.mjs
	@bun tools/cross-client-harness/archive/checks-selftest.mjs
	@bun tools/cross-client-harness/archive/logcatclassify-selftest.mjs
	@bun tools/cross-client-harness/archive/devices-selftest.mjs
	@bun tools/cross-client-harness/archive/phonefocus-selftest.mjs
	@bun tools/cross-client-harness/archive/debris-selftest.mjs
	@bun tools/cross-client-harness/archive/gate-selftest.mjs
	@bun tools/cross-client-harness/archive/instrument-selftest.mjs
	@bun tools/cross-client-harness/archive/spawn-selftest.mjs
	@bun tools/cross-client-harness/archive/estate-selftest.mjs
	@bun tools/cross-client-harness/archive/a1plan-selftest.mjs
	@bun tools/cross-client-harness/archive/seedargs-selftest.mjs
	@bun tools/cross-client-harness/archive/identity-selftest.mjs
	@bun tools/cross-client-harness/archive/devproxy-selftest.mjs
	@bun tools/cross-client-harness/archive/devfault-selftest.mjs
	@bun tools/cross-client-harness/archive/keptadmission-selftest.mjs
	@bun tools/cross-client-harness/archive/exit-selftest.mjs
	@bun tools/cross-client-harness/archive/verdict-selftest.mjs
	@bun tools/cross-client-harness/archive/staleness-selftest.mjs
	@bun tools/cross-client-harness/archive/idpform-selftest.mjs
	@bun tools/cross-client-harness/archive/lucide-selftest.mjs
	@bun tools/cross-client-harness/archive/ports-selftest.mjs
	@bun tools/cross-client-harness/archive/transport-selftest.mjs
	@bun tools/cross-client-harness/archive/imports-selftest.mjs
	@bun tools/cross-client-harness/archive/origin-selftest.mjs
	@bun tools/cross-client-harness/archive/deployed-wasm-selftest.mjs
	@bun tools/cross-client-harness/archive/ready-selftest.mjs
	@bun tools/cross-client-harness/archive/servable-selftest.mjs
	@bun tools/cross-client-harness/archive/residue-selftest.mjs
	@bun tools/cross-client-harness/archive/gate-probe-selftest.mjs
	@bun tools/cross-client-harness/archive/usability-selftest.mjs
	@bun tools/cross-client-harness/archive/sourcestamp-selftest.mjs
	@bun tools/cross-client-harness/archive/selector-selftest.mjs
	@bun tools/cross-client-harness/archive/purgedevices-selftest.mjs
	@bun tools/cross-client-harness/archive/caption-selftest.mjs
	@bun tools/cross-client-harness/archive/click-recorder-selftest.mjs
	@bun tools/cross-client-harness/archive/open-aim-selftest.mjs
	@bun tools/cross-client-harness/archive/picker-selftest.mjs
	@bun tools/cross-client-harness/archive/names-selftest.mjs
	@bun tools/cross-client-harness/archive/ownedpaths-selftest.mjs
	@bun tools/cross-client-harness/archive/expectations-selftest.mjs
	@bun tools/cross-client-harness/archive/serverwindow-selftest.mjs
	@bun tools/cross-client-harness/archive/startpoint-selftest.mjs
	@bun tools/cross-client-harness/archive/pendingfixture-selftest.mjs
	@bun tools/cross-client-harness/archive/commitreport-selftest.mjs
	@bun tools/cross-client-harness/archive/epochfork-selftest.mjs
	@bun tools/cross-client-harness/archive/consoleorigin-selftest.mjs
	@bun tools/cross-client-harness/archive/phone-ios-selftest.mjs
	@bun tools/cross-client-harness/archive/webkit-input-selftest.mjs
	@bun tools/cross-client-harness/archive/ios-observables-selftest.mjs
	@bun tools/cross-client-harness/archive/ios-device-selftest.mjs
	@bun tools/cross-client-harness/archive/sendtrace-selftest.mjs
	@bun tools/cross-client-harness/archive/deploy-selftest.mjs
	@bun tools/cross-client-harness/archive/fault-selftest.mjs
	@bun tools/cross-client-harness/archive/campaign-selftest.mjs
	@bun tools/cross-client-harness/archive/invariant-selftest.mjs
	@bun tools/cross-client-harness/archive/floor-selftest.mjs
	@bun tools/cross-client-harness/archive/cc-selftest.mjs
	@bun tools/cross-client-harness/archive/settle-selftest.mjs
	@bun tools/cross-client-harness/archive/leaf-selftest.mjs
	@bun tools/cross-client-harness/archive/gap-selftest.mjs
	@bun tools/cross-client-harness/archive/offline-selftest.mjs
	@bun tools/cross-client-harness/archive/kill-selftest.mjs
	@bun tools/cross-client-harness/archive/admit-selftest.mjs
	@bun tools/cross-client-harness/archive/devrows-selftest.mjs
	@bun tools/cross-client-harness/archive/salon-selftest.mjs
	@bun tools/cross-client-harness/archive/big-selftest.mjs
	@bun tools/cross-client-harness/archive/listrace-selftest.mjs
	@bun tools/cross-client-harness/archive/callweb-selftest.mjs
	@bun tools/cross-client-harness/archive/liveweb-selftest.mjs
	@bun tools/cross-client-harness/archive/ssh-selftest.mjs
	@bun tools/cross-client-harness/archive/removals-selftest.mjs
	@bun tools/cross-client-harness/archive/grantpanel-selftest.mjs
	@bun tools/cross-client-harness/archive/testerbuild-selftest.mjs
	@bun tools/cross-client-harness/archive/devicenotice-selftest.mjs
	@bun tools/cross-client-harness/archive/handrow-selftest.mjs
	@echo "${GREEN}✅ Harness self-tests OK${RESET}"

# THE SELF-TESTS THAT NEED THE RIG UP, and therefore not the CI gate. `test-harness` runs on a fresh
# checkout with no devices and no `names.mjs`; this one drives a real browser on W2, so it is run by
# hand when `tabs.mjs`, `chat.mjs` or the preflight's tab repair changes. `gate-selftest.mjs` is what
# stops one of these being added back to the gate, where it can only fail.
test-harness-device:
	@echo "${BLUE}🧪 Harness self-tests needing a live rig…${RESET}"
	@bun tools/cross-client-harness/archive/tabguard-selftest.mjs
	@bun tools/cross-client-harness/archive/fault-live-selftest.mjs
	@echo "${GREEN}✅ Device self-tests OK${RESET}"

# Criterion benchmarks for mls-core hot paths (Phase 3 baseline)
bench-mls:
	@echo "${BLUE}📊 Running mls-core Criterion benchmarks…${RESET}"
	@cd frontend/mls-core && cargo bench -p mls-core --bench mls_perf
	@echo "${GREEN}✅ MLS benchmarks done${RESET}"

# Tests Gateway Rust
test-gateway:
	@echo "${BLUE}🧪 Testing Chat Gateway…${RESET}"
	@cd apps/chat-gateway && $(RUST_TEST_CMD)

# Tests Service Historique
# `node --run`, matching `.github/workflows/ci.yml` exactly. These suites are jest, and jest
# under the bun runtime fails in all four services (measured 2026-11-17, the table in
# docs/wiki/services/nestjs-framework.md), so `bun run` here meant `make test` and the pipeline
# executed the same files on two different runtimes. `node --run` forwards everything after `--` (verified), so
# `--coverage` still reaches jest. No npm: the runtime is the dependency, the package manager
# is not.
test-history:
	@echo "${BLUE}🧪 Testing Chat Delivery Service…${RESET}"
	@cd apps/chat-delivery-service && node --run test -- --coverage

build-frontend:
	@echo "${BLUE}🚀 Building frontend…${RESET}"
	@echo "${BLUE}🔄 Generating WASM + protobuf bindings…${RESET}"
	@cd frontend && bun run generate
	@echo "${BLUE}🔄 Building SvelteKit (adapter-static, la forme TAURI)…${RESET}"
	@cd frontend && bun run build
	@echo "${GREEN}✅ Frontend buildé${RESET}"
	@echo "${YELLOW}ℹ️  Ceci n'est PAS la forme que la pile locale sert : voir 'make local-frontend'${RESET}"

# ── METTRE LE CODE COURANT SUR LA PILE LOCALE ────────────────────────────────────────────────
# LA CIBLE QUI MANQUAIT, ET SON ABSENCE COÛTE UN CONTENEUR MORT (2026-09-04).
#
# `kit.config.js` choisit adapter-STATIC sauf si `BUILD_WEB` est posé - la polarité est
# volontaire (Tauri par défaut). Les deux images frontend de la pile locale veulent l'autre forme :
# `Dockerfile.frontend-ssr` fait `COPY frontend/build ./` et lance `node index.js`, `Dockerfile.
# frontend` fait `COPY frontend/build/client` et `build/prerendered`. Un `bun run build` nu ne
# produit aucun des trois : l'image se construit sans erreur et le conteneur meurt au démarrage sur
# `Cannot find module '/app/index.js'`. C'est exactement le mode de défaillance que le commentaire
# du `.dockerignore` appelle « le pire possible : un succès ».
#
# Et rebâtir `frontend-ssr` seul ne suffit pas : nginx détient SA copie des assets, donc un client
# rechargé prendrait l'ancien JS avec le nouveau shell. Les deux images, toujours.
#
# ET `VITE_FRONTEND_URL` EST CELLE DE LA PILE, PAS CELLE DU SERVEUR DE DEV. `frontend/.env` est
# généré pour `bun run dev` et y met `http://localhost:1420`, ce qui est juste POUR LUI ; ce build-ci
# est servi par nginx sur 8081. Or `publicAppOrigin()` préfère cette variable à l'origine de la
# fenêtre (il le faut, sinon Tauri partagerait `tauri.localhost`), donc le build héritait de l'URL du
# serveur de dev et TOUT LIEN PARTAGEABLE pointait vers une application qui n'est pas celle qu'on
# utilise. Mesuré le 2026-09-05 par GRP-4 : le lien d'invitation d'un groupe sortait en
# `http://localhost:1420/g/join/<token>`. Une variable, deux consommateurs, deux bonnes réponses -
# celle du consommateur est posée ici.
# La forme est ASSERTÉE, pas espérée : trois chemins, et un échec nomme la variable manquante.
local-frontend:
	@echo "${BLUE}🔄 Building SvelteKit pour la pile locale (BUILD_WEB=1, adapter-node)…${RESET}"
	@cd frontend && BUILD_WEB=1 VITE_FRONTEND_URL=http://localhost:$${CANARI_LOCAL_API_PORT:-8081} bun run build
	@for f in frontend/build/index.js frontend/build/client frontend/build/prerendered; do 	  if [ ! -e "$$f" ]; then 	    echo "${RED}❌ $$f absent : le build n'a pas la forme web. BUILD_WEB=1 a-t-il été pris ?${RESET}"; 	    exit 1; 	  fi; 	done
	@echo "${BLUE}🔄 Kit de transcription sur l'appareil (le modèle, vérifié par SHA-256)…${RESET}"
	@bun tools/transcription-assets/build.mjs --out frontend/build/transcription
	@echo "${GREEN}✅ Forme web vérifiée (index.js + client/ + prerendered/)${RESET}"
	@echo "${BLUE}🔄 Rebuild des DEUX images frontend (nginx sert les assets, ssr sert le HTML)…${RESET}"
	@$(LOCAL_COMPOSE) up -d --build frontend-ssr nginx
	@$(MAKE) --no-print-directory check-services
	@echo "${BLUE}ℹ️  Un navigateur déjà ouvert garde l'ancien code : recharger (le harness le fait via bundle.mjs)${RESET}"

# ── LA PILE LOCALE : UN SEUL NOM DE PROJET, ÉCRIT UNE FOIS ───────────────────────────────────
# `docker compose` déduit le nom du projet du DOSSIER du fichier compose, soit `local` - et il
# existe sur cette machine un projet `local` venant d'un ancien checkout, dans un autre dossier, avec
# ses propres conteneurs qui lient 3000, 3010, 3012, 3014 et 9092. Sans `-p`, `make run-services`
# faisait donc `down --remove-orphans` puis `up --build` sur CE projet-là, en laissant la vraie pile
# intacte : deux estates, des ports en conflit, et un `docker compose ps` qui ne parle pas de celle
# que le harness interroge. Mesuré le 2026-09-04 - `docker compose ls` listait les deux.
#
# `canari-local` est le nom que la campagne, le harness et toutes les commandes de cette session
# utilisent. Il est ici, une fois, et chaque cible passe par $(LOCAL_COMPOSE).
LOCAL_PROJECT ?= canari-local
LOCAL_COMPOSE = docker compose -p $(LOCAL_PROJECT) -f infrastructure/local/docker-compose.yml --env-file infrastructure/.env

run-services:
	@echo "${BLUE}🚀 Starting services…${RESET}"
	@echo "${BLUE}ℹ️ call-service (SFU) démarré sur le port 3004${RESET}"
	@$(LOCAL_COMPOSE) down --remove-orphans || true
	@$(MAKE) --no-print-directory local-stack-up
	@$(MAKE) --no-print-directory check-services

# THE ONE WAY THE LOCAL STACK COMES UP (run-services, reload-services, reset-services): containers
# started, healthy, then the migration files replayed over the schema they just built.
local-stack-up:
	@$(LOCAL_COMPOSE) up -d --build --wait --remove-orphans || { $(MAKE) --no-print-directory check-services; exit 1; }
	@$(MAKE) --no-print-directory apply-local-migrations
	@$(MAKE) --no-print-directory seed-local-spaces

# LA GRILLE (campus, formations) ET SES ESPACES: les migrations 247 et 248 lues telles quelles (des fichiers
# de données que le rejeu saute). Idempotent. Voir infrastructure/local/spaces-seed-sql.mjs.
seed-local-spaces:
	@bun infrastructure/local/spaces-seed-sql.mjs | $(LOCAL_COMPOSE) exec -T postgres psql -X -q -v ON_ERROR_STOP=1 -U admin -d auth_db
	@echo "local spaces: the grid (migrations 247 and 248) and its spaces seeded"

# LES FICHIERS DE MIGRATION, REJOUÉS SUR LA BASE LOCALE (2026-11-30). Le schéma local vient de
# `synchronize` ; sans ceci, une table que SEULE une migration crée (090, 071) n'existait jamais ici.
# `up --wait` rend la main quand les services ont un healthcheck vert, donc quand leur schéma est
# construit : c'est ce fait, pas une horloge, qui autorise le rejeu. Toute la logique et le pourquoi
# sont dans le script (infrastructure/local/apply-local-migrations.sh).
apply-local-migrations:
	@LOCAL_COMPOSE="$(LOCAL_COMPOSE)" LOCAL_PROJECT="$(LOCAL_PROJECT)" bash infrastructure/local/apply-local-migrations.sh

# `up -d` REND 0 DÈS QUE LES CONTENEURS SONT LANCÉS, PAS QUAND ILS TIENNENT (2026-09-02).
# Mesuré ce jour-là : trois services NestJS sont sortis en (1) quelques secondes après le
# démarrage - un `dist/` partiel dû à un `.tsbuildinfo` resté dans le contexte Docker - et la
# cible affichait « ✅ Services démarrés ». C'est la règle de la maison appliquée au Makefile :
# un portail vert n'est pas un système qui marche. On laisse le temps de mourir, puis on regarde.
check-services:
	@sleep 8
	@dead=$$($(LOCAL_COMPOSE) ps -a --format '{{.Service}}\t{{.State}}' | awk -F'\t' '$$2 != "running" { print $$1 }'); \
	  if [ -n "$$dead" ]; then \
	    echo "${RED}❌ Services non démarrés :${RESET} $$(echo $$dead | tr '\n' ' ')"; \
	    for s in $$dead; do \
	      echo "${YELLOW}── logs $$s ──${RESET}"; \
	      $(LOCAL_COMPOSE) logs --tail 15 "$$s"; \
	    done; \
	    exit 1; \
	  fi
	@echo "${GREEN}✅ Services démarrés et toujours vivants${RESET}"

reload-services:
	@echo "${BLUE}🔄 Reloading services…${RESET}"
	@$(LOCAL_COMPOSE) down --remove-orphans && \
		$(MAKE) --no-print-directory local-stack-up
	@echo "${GREEN}✅ Services rechargés${RESET}"

reset-services:
	@echo "${BLUE}🔄 Resetting services (stop + remove volumes)…${RESET}"
	@$(LOCAL_COMPOSE) down -v --remove-orphans && \
		$(MAKE) --no-print-directory local-stack-up
	@echo "${GREEN}✅ Services reset${RESET}"

# ── Garage (local object storage) ────────────────────────────────────────
# NOTHING PROVISIONS GARAGE HERE, AND NOTHING SHOULD: `garage server --single-node --default-bucket`
# (docker-compose.yml) builds the layout, imports the access key and creates the bucket from the
# GARAGE_* values in `infrastructure/.env` on every boot with an empty `garage_meta`. A make target
# doing the same thing is a second implementation of a step that already works, and it hid the real
# defect for an evening on 2026-09-10.
#
# THE REAL DEFECT WAS `restart`. A container keeps the environment it was CREATED with, so a
# media-service created before `.env` carried GARAGE_ACCESS_KEY_ID went on presenting the compose
# default `minioadmin` for ever, and Garage answered `403 No such key: minioadmin` at every boot.
# `restart` never re-reads `.env`; only `up -d --force-recreate` does. Everything below that needs
# new environment therefore recreates rather than restarts.

# The ONE repair for a key whose secret no longer matches `.env`: Garage TOMBSTONES a deleted access
# key id and refuses for ever to re-create it -
#
#   ImportKey returned KeyAlreadyExists (409): Key canarilocal already exists in data store.
#   Even if it is deleted, we can't let you create a new key with the same ID. Sorry.
#
# - so the credentials cannot be re-imported and the metadata volume has to go. Local media blobs go
# with it, which on a workstation is test data. Measured 2026-09-10, the hard way.
garage-reset:
	@echo "${YELLOW}⚠️  Wiping Garage metadata and data - local media blobs are lost${RESET}"
	@$(LOCAL_COMPOSE) rm -sf garage
	@docker volume rm -f $(LOCAL_PROJECT)_garage_meta $(LOCAL_PROJECT)_garage_data
	@$(LOCAL_COMPOSE) up -d garage
	@$(LOCAL_COMPOSE) up -d --force-recreate media-service
	@echo "${GREEN}✅ Garage rebuilt from infrastructure/.env${RESET}"

reset-services-prod: production-check
	@echo "${BLUE}🔄 Resetting services (stop + remove volumes)…${RESET}"
	@docker compose -f infrastructure/docker-compose.prod.yml --env-file infrastructure/.env down -v --remove-orphans && \
		( docker compose -f infrastructure/docker-compose.prod.yml --env-file infrastructure/.env pull || \
		  echo "${YELLOW}⚠️  Pull partiel/échoué - tentative de démarrage avec images locales disponibles${RESET}" ) && \
		docker compose -f infrastructure/docker-compose.prod.yml --env-file infrastructure/.env up -d --remove-orphans
	@echo "${GREEN}✅ Services reset${RESET}"

update-services-prod: production-check
	@echo "${BLUE}🔄 Updating services…${RESET}"
	@docker compose -f infrastructure/docker-compose.prod.yml --env-file infrastructure/.env pull
	@docker compose -f infrastructure/docker-compose.prod.yml --env-file infrastructure/.env up -d --remove-orphans
	@echo "${GREEN}✅ Services rechargés${RESET}"

# ── CI Pipeline ──────────────────────────────────────────────────────────────
# EVERY CHECK A WORKSTATION CAN RUN, whatever changed: the pre-push plan with every scope on
# (`.github/scripts/local-ci.sh all`, 2026-11-15), through the same commands CI runs. It used to
# be `lint-frontend test`, a second list of its own that ran neither the services nor the Rust
# gates the way CI does. docs/wiki/cicd.md, "Checks at commit, at push, and in CI only".
# Usage: make run-ci
run-ci:
	@bash .github/scripts/local-ci.sh all
	@echo ""
	@echo "${BOLD}${GREEN}✅ CI COMPLETE - tous les checks ont passé${RESET}"
	@echo ""

lint-frontend:
	@echo "${BLUE}🧹 Type-checking & linting frontend…${RESET}"
	@cd frontend && bun run check && bun run lint && bun run format:check
	@echo "${GREEN}✅ Frontend type-check + lint OK${RESET}"


# The migration baselines (docs/wiki/infrastructure/migration-baseline.md): baseline + newer files == the
# whole old chain, the committed files are what the generator emits, and the equivalence test can fail.
# Needs the three ORM services' dependencies (the entities are compiled with their tsc), so it is its own
# target and its own CI step rather than part of the seconds-long `test-ci-scripts`.
test-migration-baseline:
	@cd tools/migration-baseline && bun install --frozen-lockfile --silent && bun test --timeout 900000

# The same baselines on a REAL Postgres (the CI service), through the real runner and the real psql: the one
# proof the stub and PGlite cannot give. Needs MIGRATION_TEST_DATABASE_URL (a throwaway local migration_baseline_probe).
test-migration-baseline-postgres:
	@bash .github/scripts/tests/migration-baseline-postgres.test.sh
