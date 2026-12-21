## Request bursts: what the first pass left (2026-12-17)

target: 1.12.1

The first pass ([decision](../decisions/2026-12-17/request-bursts.md)) removed the logo and group-row
fan-outs. Left:

- **Server-emitted bare cover images, the rest**: the SEO head now takes the true name (`.webp`) at
  emission (built 2026-12-21, `publicMediaUrl`); push images and any other server-built `<img>`
  address still use the bare `/api/media/public/<id>`, one distinct dynamic address each. (Reads with
  no body deadline: built, [offline-and-weak-network](../frontend/offline-and-weak-network.md).)
- **Per-opening budgets** are asserted for the connection sync, discovery, the directory, the
  conversation list and the agenda (`SCREEN_OF_IMAGES_CEILING` = 30 for a screen of images, `OPENING_CEILING`
  = 10 for data reads, `utils/crawlBudget.ts`); the feed, community open and settings have no budget test yet.
