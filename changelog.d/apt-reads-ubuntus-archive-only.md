### Fixed - a third-party apt repository on the CI runner can no longer fail a job

The apt installer now reads Ubuntu's archive only: a repository the runner ships and nothing installs from answered 403 and failed a Rust job ([cicd](docs/wiki/cicd.md#apt-on-a-hosted-runner-reads-ubuntus-archive-only)).
