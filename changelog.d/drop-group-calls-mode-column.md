### Changed - held migration 060 drops the retired `platform_config.group_calls_mode` column and its CHECK

The column has been unmapped since `1.12.5` and `calls.groupMode` stays the constant `mesh`; the drop waits for its approval line ([entry](docs/wiki/backlog.d/drop-group-calls-mode-column.md)).
