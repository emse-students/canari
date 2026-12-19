import { Medal, UserRound } from '@lucide/svelte';
import { m } from '$lib/paraglide/messages';
import type { GuideDefinition } from '../guideTypes';

/**
 * WHAT'S NEW IN 1.12.1 (docs/wiki/frontend/guided-help.md#whats-new-in-1121). At most three
 * one-line items, only what a member can SEE or DO that is new (owner, 2026-12-09): no fix, nothing
 * technical. `store/whats-new.txt` may say more. ONE id, one centred step.
 */
export const whatsNew1121: GuideDefinition = {
  id: 'whats-new-1-12-1',
  kind: 'hint',
  news: true,
  appliesTo: (pathname) => pathname === '/posts',
  steps: [
    {
      id: 'more',
      anchor: null,
      title: m.guide_news_1121_title,
      items: [
        { icon: Medal, text: m.guide_news_1121_item_medals },
        { icon: UserRound, text: m.guide_news_1121_item_strip },
      ],
    },
  ],
};
