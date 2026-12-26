### Changed - the call-answer and checkpoint-skip platform switches are removed

Both were `on` in production since 2026-12-14, so a phone now always answers a call under the keypad and always defers its MLS checkpoint, with no `/admin/platform` row; `/api/version` keeps publishing the constant `on` for older apps, and the two columns stay until a held drop ([entry](docs/wiki/backlog.d/drop-answer-unlock-checkpoint-skip-columns.md), [legacy](docs/wiki/legacy-compatibility.md#the-call-answer-and-checkpoint-skip-fields-of-apiversion-published-as-constants-2026-12-26)).
