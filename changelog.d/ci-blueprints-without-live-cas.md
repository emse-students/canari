### Fixed - the MiConnect blueprint jobs no longer depend on the school's CAS being reachable

Applying the CAS source made authentik fetch the school's discovery document live, so a timeout from the school's server turned the gate red. The jobs now resolve that name to a local stand-in serving fixed documents, with the blueprint unchanged ([cicd](docs/wiki/cicd.md#the-blueprint-jobs-never-reach-the-schools-cas-2026-12-19)).
