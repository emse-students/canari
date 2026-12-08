### Fixed - the 1.9.1 what's-new replaces 1.9.0's, and main's frontend tests are green again

`guideNews.test.ts` refused the 1.9.0 news once the app read 1.9.1. 1.9.1 now has its own two-id news (mail step gated on the mail mode, then a centred summary); `mailTabIsOn` moved to `guides/mailGate.ts` so a version's news can be replaced freely ([guided-help](docs/wiki/frontend/guided-help.md#whats-new-in-191)).
