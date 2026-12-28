/**
 * The RETIRED push switch (owner, 2026-12-24: every push is a wake, docs/wiki/protocols/content-free-push.md
 * section 12): the estate's `platform_config.push_mode`, once edited at `/admin/platform`. Kept only
 * so the settings journal still reads its past changes in plain words, and `GET /api/version` still
 * publishes it, constant `wake`, as `push.mode`.
 *
 * `full` sends today's payloads; `wake` sends a device whose binary declared it understands one a
 * content-free wake-up, and the device fetches the rest. `GET /api/version` publishes it as
 * `push.mode` for ONE reader, the privacy policy, so the text says what the estate does; no screen
 * hides anything because of it, the push itself says which shape it is. Spelled in four places,
 * held together by `pushModesAgree.test.ts`.
 */
export type PushMode = 'full' | 'wake';

/** The two values it ever held, in the order its picker offered them. */
export const PUSH_MODES: readonly PushMode[] = ['full', 'wake'];
