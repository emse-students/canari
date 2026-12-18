# The NestJS framework across the four services

## Purpose

The facts that span `core-service`, `chat-delivery-service`, `media-service` and `social-service`:
which NestJS major they run, how a framework skew is caught, and why jest runs on node. It is not
about any service's behaviour; that lives on [core](core-service.md), [chat-delivery](chat-delivery.md),
[media](media-service.md) and [social](social-service.md).

## Where it lives

| What | Path |
| --- | --- |
| Framework versions | `apps/<service>/package.json` (`@nestjs/common`, `core`, `platform-express`) |
| The skew gate | `apps/<service>/src/framework-boot.spec.ts` (four identical copies) |
| The boot-only jest config | `apps/<service>/jest-boot.json` (`test:boot` script) |
| The test script | the `test` script of each `apps/<service>/package.json` |
| Grouped update PRs | the `nestjs` group in `.github/dependabot.yml` |
| Node as the jest runtime | `Makefile` (`test-history` runs `node --run test`), `.github/workflows/ci.yml` |

## How it works today

- All four services run `@nestjs/common`, `@nestjs/core` and `@nestjs/platform-express` at the same
  major (12). The satellites (`@nestjs/config`, `typeorm`, `schedule`, `axios`) are versioned on the
  framework's major but declare a wider peer range, so a satellite may move before the core.
- NestJS 12 is ESM-only. Every service compiles to CommonJS and runs as `bun dist/main.js`; the
  runtime `require()`s the ESM framework without trouble. Only jest needed help: its module
  registry loads ESM only under `vm.SourceTextModule`, which exists with `--experimental-vm-modules`.
- Each `test` script therefore reads `node --experimental-vm-modules --disable-warning=ExperimentalWarning node_modules/jest/bin/jest.js`.
  The flag is on argv (not in `NODE_OPTIONS`) so jest workers inherit it and so `node --run test`
  (no shell, used by CI) honours it.
- `framework-boot.spec.ts` has two halves. The declared half reads every installed `@nestjs/*`
  package's `peerDependencies` and fails when one does not accept the `@nestjs/common` and
  `@nestjs/core` majors actually resolved. The observed half boots a probe module through
  `NestFactory.create`, serves one request through the express adapter and shuts down. It needs no
  database, broker or network. It runs with the normal suite.
- `jest-boot.json` is a second config (`test:boot` script) that runs only `*.boot-spec.ts` files, such
  as `app-module.boot-spec.ts` booting the service's real `AppModule`, which needs a Postgres.
- Dependabot opens the framework packages of one service as ONE grouped pull request (`nestjs` group,
  majors included), then the auto-merge ceiling decides whether it is automatic.

## Rules in force

- A NestJS package moves with `@nestjs/common` and `@nestjs/core`, as one branch per service, because
  a peer mismatch is only a warning to bun, `tsc` checks just the surface the code uses, and without
  the gate no test would build a Nest application.
- Keep the four `framework-boot.spec.ts` copies identical by copying, never by importing, because each
  answers for the `node_modules` of its own service and a shared copy would answer for whichever tree
  it loaded.
- Pass the jest flag on the command line, never as a `NODE_OPTIONS=` prefix, because the prefix is
  shell syntax and is silently inert under `node --run`.
- Keep `--disable-warning=ExperimentalWarning` next to the flag, because the flag prints one warning per
  worker per run and a line everyone learns to skip hides the next one.
- Do not add `transformIgnorePatterns` exemptions (for example for `uuid`) to the jest config, because
  under `--experimental-vm-modules` jest loads those packages through their ESM path and a
  ts-jest-rewritten CommonJS copy then fails with `exports is not defined`.
- jest runs on node and only jest; bun installs and runs every other script, because bun lacks V8's
  `CallSite` API (the `depd` package) and does not load `@nestjs/platform-express` inside jest's
  registry. It would be lifted by bun fixing those; re-try when bun or jest is bumped.
- `@nestjs/schematics` declares an optional `prettier` peer that stays uninstalled, because nothing here
  is formatted by prettier ([oxfmt](../../../oxfmt.json) is).
- Dependabot lockfiles stay at `lockfileVersion: 1`, because Dependabot's bundled bun answers
  `UnknownLockfileVersion` on a v2 file and silently stops opening pull requests for that directory.

## How to verify

```sh
cd apps/<service> && bun install --frozen-lockfile && node --run test
node --run test -- framework-boot
```

The second command runs only the framework gate; its failure message names the package to align.
`bun run test:boot` runs the real-`AppModule` boot specs.

## See also

- [libs](../libs.md), [cicd](../cicd.md) for how the dependency ceiling and auto-merge treat a major.
- [core-service](core-service.md), [chat-delivery](chat-delivery.md), [media-service](media-service.md),
  [social-service](social-service.md).
