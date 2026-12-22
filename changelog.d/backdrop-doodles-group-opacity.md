### Fixed - the background patterns are whole again, and fade as one figure

The communities "users" pattern was a mangled glyph (a clipped head circle, two stray arcs) and the gear, coin, question mark and gamepad patterns were hand-drawn approximations; they now use the Lucide shapes (the mine pattern stays custom). The patterns' transparency is applied once to the whole figure instead of per stroke, so crossings no longer show darker; the learning-path scenery drops its per-shape opacity for the same reason ([the page](docs/wiki/frontend/section-backdrops.md)).
