## P2 - a deploy refuses a tag older than the highest rollback floor recorded by an applied migration

target: 1.12.6

Every column or table drop leaves a rollback floor: an image older than the release that unmapped it still names the
dropped object, so once the migration has run every write of that image fails. Today the floors of core 055 and 056, chat-delivery
245, 250 (`dm_group_members.role`), social 213, 253, 264, 272 (`association_push_mutes`) and 273 (`spaces."openedAt"`), and chat-delivery 244 are written only in prose
([cicd](../cicd.md), the migration headers). An emergency rerun of an OLDER stable's deploy after a drop would go green
(the containers start) and then fail every write to the dropped column.

**The gate to build:** the deploy reads the highest floor among the migrations already applied on the target estate
and refuses a tag older than it, naming the migration. Each drop migration records its floor in a machine-readable
form (a header line or a table), next to the prose.

**The test that would lift it:** a deploy-script test that applies a migration recording floor `v1.12.4`, then runs the
deploy for `v1.12.3` and expects a refusal naming that migration, while `v1.12.4` and later pass.

`deploy-environment.sh`, `deploy-stack.sh` and `migrations.sh` are owner-only: this entry describes the gate, it does not
implement it.
