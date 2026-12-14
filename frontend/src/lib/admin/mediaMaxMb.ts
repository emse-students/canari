/**
 * The bounds of the upload ceiling the admin sets at `/admin/platform` (`platform_config.media_max_mb`,
 * migration 049). Spelled in five places (core `MEDIA_MAX_MB`, social `MEDIA_MAX_MB_BOUNDS`, media
 * `MEDIA_MAX_MB_HARD`, the migration CHECK, here), held together by `mediaMaxMbAgree.test.ts`.
 */
export const MEDIA_MAX_MB_BOUNDS = { min: 10, max: 1000 } as const;
