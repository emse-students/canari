/**
 * THE GAPS OF THE MODERATION AUTHORITY GRID (docs/wiki/moderation-authority.md, "The gaps and the work
 * that closes them"): one `it.todo` per cell the page tags with a bracketed tag, named
 * `[TAG] <grid>: <action> - <role>`. They live apart from the PostgreSQL grid spec because the CI job
 * running that one fails on any skipped or todo test. The parity guard
 * (`.github/scripts/tests/moderation-grid-parity.test.mjs`) fails when a tag's count here differs from
 * the page's.
 */
describe('the gaps the moderation authority page tags, one todo per cell', () => {
  it.todo("[NOTICE] posts: Read one's own hidden post, CanaReel or replay, read-only - HO");
  it.todo("[NOTICE] posts: Read one's own hidden post, CanaReel or replay, read-only - AU");
  it.todo("[NOTICE] lives: Read one's own hidden replay, read-only - HO");
  it.todo("[NOTICE] lives: Read one's own hidden replay, read-only - BC");
  it.todo('[SUSPEND] people: Suspend an account - decided 2026-11-19, not built');
  it.todo('[LIVE] reports: live, live_chat - the bureau has no queue for a live_chat line yet');
});
