### Changed - the long Linux CI jobs can run on a self-hosted runner, behind one switch

Frontend, Rust (not the Tauri crate), TS backend, integration and CI-script jobs take the self-hosted runner when `CANARI_SELF_HOSTED` is `on`, never for a fork pull request, to end the hosted-runner queue ([cicd](docs/wiki/cicd.md#the-long-linux-jobs-run-on-a-self-hosted-runner-when-the-switch-is-on-2026-12-16)).
