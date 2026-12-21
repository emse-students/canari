# VSS: an extension of the retention does not survive a reopen

**Found on the dev reading of 2026-12-20** ([the reading](../../protocols/vss-life-cycle.md#read-on-dev-2026-12-20-1121-alpha2-pass)),
and kept as the REVERSIBLE DEFAULT, for the owner to overrule.

- **Rule.** An `extend-retention` applies to a CLOSED dossier only. A `reopen` returns the dossier to
  `taken`, and a later `close` or `withdraw` starts again from the retention the dossier was FILED under
  (5 years by default), not from the extended one.
- **Observed on dev.** A dossier extended to 7 years, reopened and then withdrawn is kept 5 years.
- **Why it is kept.** The extension is a decision about a closed case; a reopened case is a different
  situation, and the referent who closes it again chooses its retention then (a closure may only keep it
  LONGER than filed, never shorter). Carrying a stale extension through a reopen would keep a dossier longer
  than anyone decided for the case as it now stands.
- **The cost.** A referent who wants the 7 years after a reopen must extend again once it is closed again.
  Nothing is lost silently: the destruction date is shown on the closed dossier.

**Charter.** Principle 3 is not touched. It touches principle 1, *Vos messages sont à vous*
([principes](../../../principes.md)), only through the retention promised at filing, which this default never
shortens: it falls back to the promise, not below it.

To overrule: make `reopen` keep the extended years as the floor of the next closure, in the core and in the
server's replay, with their shared fixtures.
