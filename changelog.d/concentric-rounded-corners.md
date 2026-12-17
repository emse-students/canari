### Fixed - Concentric rounded corners on nested web UI containers

Adjusted outer container radii, inner item radii, and padding on the web navigation rail, discussions mini-panel, segmented controls, popovers, and post media tray so nested corners follow `R_outer = R_inner + padding`. All the large desktop panels now share one `--radius-panel` token (16 px) ([design-reference](docs/wiki/frontend/design-reference.md#41-canaris-radius-scale-and-the-concentric-rule-owner-2026-12-17)).
