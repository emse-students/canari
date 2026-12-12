import { Clapperboard } from '@lucide/svelte';
import { m } from '$lib/paraglide/messages';
import type { GuideDefinition } from '../guideTypes';

/**
 * FIRST-TIME HINT - the CanaReels icon at the right end of the feed's tab row. It points at the
 * control that OPENS the full-screen viewer (a help never runs over a viewer, and never points
 * inside one), and says what the viewer holds.
 */
export const reelsHint: GuideDefinition = {
  id: 'hint-reels',
  kind: 'hint',
  appliesTo: (pathname) => pathname === '/posts',
  replay: { label: m.guide_hint_reels_title, route: '/posts' },
  steps: [
    {
      id: 'reels',
      anchor: 'posts.reels',
      // BESIDE the icon, never below it: the icon is the last control of the feed's tab row, so
      // `auto` took "below" and the bubble sat on the first post of the feed (2026-12-08).
      placement: 'left',
      icon: Clapperboard,
      title: m.guide_hint_reels_title,
      body: m.guide_hint_reels_body,
    },
  ],
};
