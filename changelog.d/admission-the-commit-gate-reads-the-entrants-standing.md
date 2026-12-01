### Changed - the commit gate reads whether an entrant holds a leaf, and counts it (admission fix-forward, slice 4)

The delivery service now reads, on the base it stores, whether a person entering a group conversation by their own commit already holds a leaf there, and counts each entry no member made; it still refuses nothing. A refusal by a member could never be lifted, so the refusal will live at this gate instead ([admission-fix-forward](docs/wiki/protocols/admission-fix-forward.md#slice-4---the-refusal-belongs-to-the-ordering-point-designed-2026-12-01)).
