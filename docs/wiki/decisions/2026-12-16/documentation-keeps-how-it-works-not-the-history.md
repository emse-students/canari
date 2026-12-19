# The documentation keeps how things work today, not their history

Owner, 2026-12-16: *"on s'en fiche d'avoir autant de memoire, on veut savoir ou et comment marchent
les choses, pour la memoire il y a le changelog surtout"*. Charter principle 8 (durability): the
project is handed over each year to two or three maintainers plus contributors, and 2.7 million
words of mixed memory cannot be read.

- Readers are people AND AI agents: precise technical pages readable by both, plus plain-language
  French pages for every area.
- History (incident stories, dated measurements, refuted attempts, superseded decisions) is DELETED,
  not archived: git and `CHANGELOG.md` keep it. What stays: how it works today, the rules in force,
  the reason of each rule in one sentence.
- A decision still in force becomes a rule with its reason on the page it governs; then its decision
  page goes.
- Languages: guides and plain-language pages in French, technical reference in English.
- Contributors report bugs and ideas through GitHub issues; a contributor's machine runs the minimum
  checks, CI runs the rest.
- Handover: two or three maintainers a year; who can publish a version and reach production is the
  subject of [the handover guide](../../../user-guide/passation.md).

Applied by [the documentation standard](../../documentation-standard.md); the order of work is
[the documentation overhaul plan](../../backlog.d/documentation-overhaul-remaining-areas.md).
