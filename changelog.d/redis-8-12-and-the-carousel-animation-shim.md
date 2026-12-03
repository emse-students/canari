### Fixed - redis moves to 8.12 in CI and both compose files together, postgres majors are held, a carousel test adopts the animation shim

`redis` 8.10 -> 8.12 moves the CI services and production's pin in one change (a lone compose bump fails the "bump them together" self-test), `postgres` majors are ignored by Dependabot until the owned upgrade ([backlog](docs/wiki/backlog.d/postgresql-19-moves-by-hand-with-a-dump-and-restore.md)), and `SuggestionCarousel`'s test adopts `adoptTransitionAnimations` like its siblings ([cicd](docs/wiki/cicd.md)).
