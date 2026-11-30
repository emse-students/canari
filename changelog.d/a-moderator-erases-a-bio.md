### Added - a platform admin or a BDE moderator can erase an offensive bio, never rewrite it; the erased text is recorded

A `user` report in the moderation queue now offers "Effacer la bio" beside the mutes, with a required reason. The route is core-service's and asks social-service whether a BDE moderator moderates the person; the erased text, actor, role and reason are kept in `bio_erasures` (migration 035) for as long as the account, so a wrongful erasure can be put back ([moderation-and-blocking](docs/wiki/moderation-and-blocking.md#a-moderator-erases-a-bio-decision-16-2026-11-30)).
