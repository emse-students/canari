### Fixed - migrations 248 and 053 are polished before any estate applies them

248 now gates all four removed couples before it writes anything, and counts content as lost only when no KEPT space holds it (content spread over two removed couples is refused, naming the right couple). 053 no longer fails on an account whose `cursus` is not a list, a bug the new PostgreSQL test caught. Both files carry the lead's approval line, after the deep review of 2026-12-27 ([cicd](docs/wiki/cicd.md#a-migration-the-owner-must-approve-is-held-2026-11-01)).
