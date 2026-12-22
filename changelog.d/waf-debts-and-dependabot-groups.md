### Fixed - 31 request bodies the WAF guard could not measure are now declared, and a reel purge of 500 no longer reaches the WAF wall

Media-service and the Lydia routes of core-service type their JSON bodies as bounded DTOs (31 recorded debts leave the baseline), and the reel purge client batches 499 items, not 500: with its `reason` that was 1001 leaves. The bun Dependabot groups no longer pretend to split development from production ([request-body-ceiling](docs/wiki/infrastructure/request-body-ceiling.md)).
