## P3 - The register omits two VSS tables, and four VSS pages carry a stale status

target: 1.12.3

Found while writing [the VSS security model](../vss-security-model.md) (2026-12-23), listed in
[its inconsistencies](../vss-security/changes-and-inconsistencies.md):

- Register row C42 ([register](../compliance/register-of-processing.md)) names no `vss_dossier_blobs`
  (migration 233, encrypted attachment chunks) and no `vss_dossier_notes` (migration 234, the referents'
  private notes). Add them to the row with what each holds, its retention (the dossier's, by cascade) and
  that the server reads neither.
- `protocols/vss-dossiers.md` says slices 1, 2 and 3a are built (3b and 4 are too); `vss-reporting.md` still
  says the demonstration runs in production and titles built slices "planned"; this entry's own sibling,
  [vss-reporting-scheme](vss-reporting-scheme.md), and the roadmap line of 2026-12-21 say `1.12.2` ships the
  production switch while `v1.12.1` already carried it.

Fix the texts to what the code and the tags say, keep the register and the privacy policy's paragraph in step,
then delete this entry when it ships.
