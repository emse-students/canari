/**
 * The reserved origin of the demo's fake API (a `.invalid` name, which no DNS can resolve). Written
 * here AND in `demo/vitePlugin.js` (which cannot import TypeScript); `demoBuild.test.ts` pins that
 * the two are the same string.
 */
export const DEMO_API_ORIGIN = 'https://api.demo.canari.invalid';
