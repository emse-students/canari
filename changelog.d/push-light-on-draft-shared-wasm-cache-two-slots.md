### Changed - CI tooling: a push on a draft pull request runs only the fast checks, the WASM is built once per machine, two heavy checks run at once

The full local CI is owed once before a pull request is marked ready (`local-ci.sh ready`); the WASM is cached by a hash of its inputs outside the repositories; the machine slot allows two holders on a 16-core machine ([cicd](docs/wiki/cicd.md#the-push-is-light-on-a-draft-and-the-wasm-is-built-once-per-machine-2026-12-16)).
