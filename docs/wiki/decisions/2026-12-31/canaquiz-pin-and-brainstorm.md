# CanaQuiz pin, drop pin and brainstorm (taken by the lead during the owner's absence, 2026-12-31, recommended option)

Three design questions of the [backlog entry](../../backlog.d/canaquiz-a-live-quiz-anyone-can-run.md), answered on the entry's own recommended option while the owner is away. Each is reversible (no data depends on it yet: the switch is off in production). Mechanism: [canaquiz-pin-brainstorm](../../frontend/modules/canaquiz-pin-brainstorm.md).

- **Pin on an image and drop a pin.** The correct area is a CIRCLE (centre and radius as shares of the image), not a free polygon, scored like the slider: 80 % accuracy, 20 % speed. The question image is the base and is mandatory. Charter: simplicity.
- **Brainstorm.** Three timed steps run by the host: each player sends up to 5 ideas, the server groups near-identical ones (lower case, accents stripped, edit distance 1 for texts of 5 letters or more), the host fixes the groups by hand, each player has 3 votes; the 3 most voted groups earn their authors 1,000 points each. Charter: independence (no AI, no third party).
- **Slice 5, the load measurement.** A bun script joins N guests through the public routes plus a host game, in steps 50, 100, 250, 500, and reads answer latency and fan-out lag; the lead runs it against dev ([tool](../../../../tools/canaquiz-load/README.md)).
