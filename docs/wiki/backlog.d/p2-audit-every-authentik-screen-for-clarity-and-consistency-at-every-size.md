## P2 - Audit every authentik (MiConnect) screen: clear, readable and consistent at every screen size (2026-12-13)

target: 1.10.2

Owner request, 2026-12-13. Observed on the source-selection stage: the title is offset from the body,
the divider runs to the card edge while the content keeps its padding, and the card is clipped on the
right. The assets load fine (the CSS answers 200), so the defect is in the brand theme, not in delivery.

Done when every screen the sign-in flow can show (identification, password, source selection, MFA,
consent, error and recovery stages) has been read at phone, tablet and desktop widths, each defect is
fixed in the theme, and a screenshot check over those stages guards the layout. The theme source and
its deployment are described in the authentik wiki page; no host or account detail belongs here.
