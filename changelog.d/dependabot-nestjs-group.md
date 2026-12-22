### Fixed - Dependabot groups the @nestjs packages again

The bun catch-all groups ignored `dependency-type` and swallowed every `@nestjs/*` package, so twelve single pull requests opened on 2026-12-21; they now exclude `@nestjs/*` and the `nestjs` group is the only one left for it (see the comment in `.github/dependabot.yml`).
