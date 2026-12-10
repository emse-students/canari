## P3 - the app shows no note saying the legal texts are French only

target: 1.10.2

_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.9.1; 1.10.0 holds in-flight work only)._

**Decided by the owner, 2026-12-06** ([open-questions](../open-questions.md#whether-the-three-legal-documents-should-be-localized-at-all---decided-owner-2026-12-06)): the terms of use, the privacy policy and the child-safety standards stay French only, and the French text alone governs.

Build: in English, the three legal pages show a short note saying so, as a Paraglide string (`messages/en.json`, with its `fr.json` counterpart). The bodies are NOT translated and NOT moved into Paraglide; a non-contractual English summary is possible later and is its own entry. A component test asserts the note is present in English and absent in French.
