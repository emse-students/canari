## P2 - Dark-mode contrast: dashboard subtitles and the Mail fields

target: 1.10.0

Part of the 1.10.0 UI-homogeneity programme ([decision](../decisions/owner-decisions-of-2026-12-08-ui-homogeneity.md)). The owner's screenshots show
the dashboard hub's subtitles and the Mail compose and search fields almost invisible in dark mode.
Measure each foreground against its background with the contrast helper the design reference uses
([design-reference](../frontend/design-reference.md)), fix by choosing the right existing token (a
contrast that seems to need a new token is usually a background that is not what the token says), and
add a test asserting the pairs reach AA (4.5:1 for text, 3:1 for a field edge). Check the other hubs
(`SectionHub`) and every `text-text-muted` on `cn-surface-alt` in dark while there.
