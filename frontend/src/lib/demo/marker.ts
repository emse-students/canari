/**
 * The token every demo module carries, so a build can be asked "is the demo in you?" by reading its
 * OUTPUT (`scripts/check-no-demo.mjs`): a minifier rewrites names and drops dead code, but never a
 * string that is read. Kept in one place so the checker and the modules cannot drift apart.
 */
export const DEMO_MARKER = 'canari-demo-build:v1';
