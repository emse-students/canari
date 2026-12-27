### Changed - the group calls platform switch is removed

It was `mesh` in production since 2026-12-14, so a group conversation now always calls peer to peer (4 in audio, 3 in video) with no `/admin/platform` row; `/api/version` keeps publishing `calls.groupMode: 'mesh'` for older apps. The column stays until a held drop ([entry](docs/wiki/backlog.d/drop-group-calls-mode-column.md), [legacy](docs/wiki/legacy-compatibility.md#the-group-calls-field-of-apiversion-published-as-a-constant-2026-12-27)).
