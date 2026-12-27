### Fixed - the release workflow parses again, and every workflow file is now parsed in CI

Two job names carried an unquoted `: `, so GitHub rejected `release.yml` and `v1.12.4-alpha.2` started no run at all; a new self-test parses every workflow and composite action as YAML ([cicd](docs/wiki/cicd.md)).
