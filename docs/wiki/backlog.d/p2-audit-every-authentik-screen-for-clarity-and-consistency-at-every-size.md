## P2 - Audit every authentik (MiConnect) screen: clear, readable and consistent at every screen size (2026-12-13)

target: 1.10.3

Owner request, 2026-12-13. Observed on the source-selection stage: the title is offset from the body,
the divider runs to the card edge while the content keeps its padding, and the card is clipped on the
right. The assets load fine (the CSS answers 200), so the defect is in the brand theme, not in delivery.

Done when every screen the sign-in flow can show (identification, password, source selection, MFA,
consent, error and recovery stages) has been read at phone, tablet and desktop widths, each defect is
fixed in the theme, and a screenshot check over those stages guards the layout. The theme source and
its deployment are described in the authentik wiki page; no host or account detail belongs here.

_2026-12-13, first pass (this entry stays): the public stages (identification, password, fallback refusal, enrolment refusal, 404) were read at 360 / 768 / 1280 px and the clipped source buttons, the double padding and the edge-to-edge divider are fixed in `70-brand.yaml` ([authentik](../infrastructure/authentik.md#login-page-branding)). Remaining: (1) the stages behind a sign-in (consent, MFA, source selection after a first sign-in, recovery) on a dev test account; (2) the screenshot check that guards the layout; (3) the language selector floats beside the card at 768 px but sits at the page corner at 1280 px; (4) the 404 page is in English ("Not Found") and its grey cross icon is decorative only; (5) the description under the title is left-aligned while the title is centred._
